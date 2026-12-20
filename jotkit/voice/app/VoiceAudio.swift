@preconcurrency import AVFoundation
import AudioToolbox
import Foundation

/// Each recording route feeds this framer on its own serial callback queue.
/// 640 signed mono samples at 16 kHz is exactly 40 ms. Partial buffers stay
/// with their route and cannot be sent after Stop or a new conversation.
private final class InputFrames: @unchecked Sendable {
  static let size = 1280
  private var pending = Data()
  private let send: @Sendable (Data) -> Void

  init(_ send: @escaping @Sendable (Data) -> Void) {
    self.send = send
    pending.reserveCapacity(Self.size)
  }

  func push(_ bytes: Data) {
    if pending.isEmpty, bytes.count == Self.size {
      send(bytes)
      return
    }
    pending.append(bytes)
    while pending.count >= Self.size {
      send(Data(pending.prefix(Self.size)))
      pending.removeFirst(Self.size)
    }
  }
}

/// Keep capture independent of the player's render graph. Core Audio fills
/// fixed-size interleaved PCM buffers even when the player has no output.
private final class VoiceInput {
  private var queue: AudioQueueRef?
  private let callbacks = DispatchQueue(label: "jot.voice.capture", qos: .userInitiated)

  func start(_ send: @escaping @Sendable (Data) -> Void) throws {
    let frames = InputFrames(send)
    var format = AudioStreamBasicDescription(
      mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
      mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
      mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
      mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
    var created: AudioQueueRef?
    let status = AudioQueueNewInputWithDispatchQueue(&created, &format, 0, callbacks) {
      q, buffer, _, _, _ in
      let b = buffer.pointee
      if b.mAudioDataByteSize > 0, b.mAudioDataByteSize <= b.mAudioDataBytesCapacity,
        b.mAudioDataByteSize.isMultiple(of: 2)
      {
        frames.push(Data(bytes: b.mAudioData, count: Int(b.mAudioDataByteSize)))
      }
      AudioQueueEnqueueBuffer(q, buffer, 0, nil)
    }
    guard status == noErr, let created else { throw AudioIssue.format }
    queue = created
    for _ in 0..<4 {
      var buffer: AudioQueueBufferRef?
      guard AudioQueueAllocateBuffer(created, UInt32(InputFrames.size), &buffer) == noErr,
        let buffer, AudioQueueEnqueueBuffer(created, buffer, 0, nil) == noErr
      else {
        stop()
        throw AudioIssue.format
      }
    }
    guard AudioQueueStart(created, nil) == noErr else {
      stop()
      throw AudioIssue.format
    }
  }

  func stop() {
    guard let queue else { return }
    self.queue = nil
    AudioQueueStop(queue, true)
    AudioQueueDispose(queue, true)
  }
}

/// The tap owns this converter and uses it serially on the audio render queue.
/// No AVFoundation buffer escapes the callback. The main actor gets a byte copy.
private final class MonoCapture: @unchecked Sendable {
  private let converter: AVAudioConverter
  private let format: AVAudioFormat
  private let ratio: Double

  init(source: AVAudioFormat) throws {
    guard source.sampleRate > 0, source.channelCount > 0,
      let format = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
      let converter = AVAudioConverter(from: source, to: format)
    else { throw AudioIssue.format }
    self.format = format
    self.converter = converter
    ratio = format.sampleRate / source.sampleRate
  }

  private final class Feed: @unchecked Sendable {
    var sent = false
    let buffer: AVAudioPCMBuffer
    init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
  }

  func tap(_ consume: @escaping @Sendable (Data) -> Void) -> AVAudioNodeTapBlock {
    let frames = InputFrames(consume)
    return { [self] input, _ in
      let feed = Feed(input)
      let length = AVAudioFrameCount(ceil(Double(input.frameLength) * ratio)) + 32
      guard let dst = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length) else { return }
      var error: NSError?
      let status = converter.convert(to: dst, error: &error) { _, flag in
        if feed.sent {
          flag.pointee = .noDataNow
          return nil
        }
        feed.sent = true
        flag.pointee = .haveData
        return feed.buffer
      }
      guard status != .error, error == nil, dst.frameLength > 0,
        let samples = dst.int16ChannelData?[0]
      else { return }
      frames.push(Data(bytes: samples, count: Int(dst.frameLength) * 2))
    }
  }
}

enum AudioIssue: Error { case format, overflow }

@MainActor
final class VoiceAudio {
  private struct Output {
    var id: Int
    var samples = 0
    var complete = false
    var chunks: [AVAudioPCMBuffer] = []
    var playing = false
    var played = 0
  }

  private var engine: AVAudioEngine?
  private let output = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
  private var player = AVAudioPlayerNode()
  private var queue: [Output] = []
  private var lastIndex = -1
  private var monitor: Task<Void, Never>?
  private let microphone = VoiceInput()
  private var alternate: AVAudioEngine?
  private var input: (@Sendable (Data) -> Void)?
  #if JOT_TEST_AUDIO && targetEnvironment(simulator)
    private var fixture: Task<Void, Never>?
  #endif
  private var fading = false
  private var generation = UUID()
  private var report: ((Int, Double, Bool) -> Void)?

  func start(
    record: Bool, bytes: @escaping @Sendable (Data) -> Void,
    position: @escaping (Int, Double, Bool) -> Void
  ) throws {
    end()
    report = position
    let audio = AVAudioSession.sharedInstance()
    #if JOT_TEST_AUDIO && targetEnvironment(simulator)
      try audio.setCategory(.playback, mode: .spokenAudio)
    #else
      if record {
        try audio.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
        if #available(iOS 18.2, *), audio.isEchoCancelledInputAvailable {
          try? audio.setPrefersEchoCancelledInput(true)
        }
      } else {
        try audio.setCategory(.playback, mode: .spokenAudio)
      }
    #endif
    try audio.setActive(true)
    let engine = AVAudioEngine()
    self.engine = engine
    player = AVAudioPlayerNode()
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: output)
    engine.prepare()
    try engine.start()
    if record {
      input = bytes
      #if JOT_TEST_AUDIO && targetEnvironment(simulator)
        if !ProcessInfo.processInfo.arguments.contains("-StallInput") { feedFixture(bytes) }
      #else
        guard audio.isInputAvailable else { throw AudioIssue.format }
        do { try microphone.start(bytes) } catch { try retryInput() }
      #endif
    }
    monitor = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(245))
        if !Task.isCancelled { self?.tick() }
      }
    }
  }

  // Try the hardware format on an independent input engine once if
  // the preferred queue cannot start or stops delivering samples.
  func retryInput() throws {
    guard let input, alternate == nil else { throw AudioIssue.format }
    microphone.stop()
    #if JOT_TEST_AUDIO && targetEnvironment(simulator)
      guard fixture == nil, !ProcessInfo.processInfo.arguments.contains("-FailInput") else {
        throw AudioIssue.format
      }
      feedFixture(input)
    #else
      let capture = AVAudioEngine()
      let node = capture.inputNode
      let bridge = try MonoCapture(source: node.outputFormat(forBus: 0))
      node.installTap(onBus: 0, bufferSize: 1024, format: nil, block: bridge.tap(input))
      alternate = capture
      capture.prepare()
      try capture.start()
    #endif
  }

  #if JOT_TEST_AUDIO && targetEnvironment(simulator)
    // Only compiled into the test target. Exercise framing and actual binary
    // WebSocket writes without requesting or sampling any microphone.
    private func feedFixture(_ bytes: @escaping @Sendable (Data) -> Void) {
      fixture = Task.detached {
        let frames = InputFrames(bytes)
        while !Task.isCancelled {
          frames.push(Data(repeating: 1, count: 502))
          frames.push(Data(repeating: 1, count: 778))
          try? await Task.sleep(for: .milliseconds(40))
        }
      }
    }
  #endif

  func accept(_ value: JotValue) throws {
    guard let index = value["output_index"].integer, index >= 0 else { return }
    switch value["type"].text {
    case "agent_output_start":
      guard index > lastIndex else { return }
      guard queue.count < 8 else { throw AudioIssue.overflow }
      queue.append(Output(id: index))
      lastIndex = index
    case "agent_output_audio":
      guard let i = queue.firstIndex(where: { $0.id == index }), !queue[i].complete,
        let data = Data(base64Encoded: value["audio"].text), !data.isEmpty, data.count % 2 == 0
      else { return }
      let frames = data.count / 2
      guard queue[i].samples + frames <= 24_000 * 180,
        let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(frames)),
        let floats = buffer.floatChannelData?[0]
      else { throw AudioIssue.overflow }
      buffer.frameLength = AVAudioFrameCount(frames)
      data.withUnsafeBytes { bytes in
        for n in 0..<frames {
          let sample = Int16(
            littleEndian: bytes.loadUnaligned(fromByteOffset: n * 2, as: Int16.self))
          floats[n] = Float(sample) / 32768
        }
      }
      queue[i].samples += frames
      queue[i].chunks.append(buffer)
      drain()
    case "agent_output_end":
      guard let i = queue.firstIndex(where: { $0.id == index }) else { return }
      queue[i].complete = true
      drain()
    case "agent_output_cancel":
      cancel(index)
    default: break
    }
  }

  private func drain() {
    guard !queue.isEmpty, !fading else { return }
    let id = queue[0].id
    if !queue[0].playing && !queue[0].complete && queue[0].samples < 7200 { return }
    if queue[0].complete && queue[0].samples == queue[0].played {
      finish()
      return
    }
    let chunks = queue[0].chunks
    queue[0].chunks.removeAll(keepingCapacity: true)
    var through = queue[0].samples - chunks.reduce(0) { $0 + Int($1.frameLength) }
    let token = generation
    for buffer in chunks {
      through += Int(buffer.frameLength)
      let count = through
      player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
        Task { @MainActor in
          guard let self, self.generation == token, self.queue.first?.id == id, !self.fading else {
            return
          }
          self.queue[0].played = max(self.queue[0].played, count)
          if self.queue[0].complete && self.queue[0].samples == count { self.finish() }
        }
      }
    }
    if !queue[0].playing && !chunks.isEmpty {
      queue[0].playing = true
      player.volume = 1
      player.play()
    }
  }

  private func seconds() -> Double {
    guard let entry = queue.first, entry.playing else { return 0 }
    let elapsed =
      player.lastRenderTime.flatMap(player.playerTime(forNodeTime:)).map {
        Double($0.sampleTime) / $0.sampleRate - AVAudioSession.sharedInstance().outputLatency
      } ?? 0
    return max(Double(entry.played) / 24_000, min(Double(entry.samples) / 24_000, elapsed))
  }

  private func tick() {
    guard let first = queue.first, first.playing, !fading else { return }
    report?(first.id, seconds(), false)
  }

  private func finish(interrupted: Bool = false) {
    guard let entry = queue.first else { return }
    let duration = interrupted ? seconds() : Double(entry.played) / 24_000
    queue.removeFirst()
    player.stop()
    fading = false
    report?(entry.id, duration, true)
    drain()
  }

  private func cancel(_ id: Int) {
    guard let i = queue.firstIndex(where: { $0.id == id }) else { return }
    if i > 0 {
      queue.remove(at: i)
      report?(id, 0, true)
      return
    }
    guard !fading else { return }
    guard queue[0].playing else {
      finish(interrupted: true)
      return
    }
    fading = true
    let current = generation
    Task { [weak self] in
      for level in [0.72, 0.42, 0.16, 0.0] {
        guard let self, self.generation == current, self.queue.first?.id == id else { return }
        self.player.volume = Float(level)
        try? await Task.sleep(for: .milliseconds(6))
      }
      if let self, self.generation == current, self.queue.first?.id == id {
        self.finish(interrupted: true)
      }
    }
  }

  func end() {
    monitor?.cancel()
    monitor = nil
    generation = UUID()
    if let entry = queue.first { report?(entry.id, seconds(), true) }
    for entry in queue.dropFirst() { report?(entry.id, 0, true) }
    report = nil
    queue.removeAll()
    fading = false
    lastIndex = -1
    input = nil
    #if JOT_TEST_AUDIO && targetEnvironment(simulator)
      fixture?.cancel()
      fixture = nil
    #endif
    microphone.stop()
    if let alternate {
      alternate.inputNode.removeTap(onBus: 0)
      alternate.stop()
      self.alternate = nil
    }
    guard let engine else { return }
    player.stop()
    engine.stop()
    self.engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
