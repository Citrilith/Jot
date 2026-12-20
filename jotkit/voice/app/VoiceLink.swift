import AVFAudio
import Foundation
import Observation

enum VoiceMode: String {
  case device = "iPhone"
  case shared = "Demo"
  case soniox = "Soniox"
}

@MainActor @Observable
final class VoiceLink {
  var surface: JotSession?
  var online = false
  var status = "Connecting…"
  var message = "Your screen will update here."
  var draft = ""
  var caption = ""
  var revision = 0
  private(set) var mode: VoiceMode = .device
  var live: Bool { mode == .soniox }
  var hasShared: Bool {
    #if targetEnvironment(simulator)
      true
    #else
      file("Pairing") != nil
    #endif
  }
  var connectingVoice = false
  var talking = false
  var recording = false
  private(set) var inputLevel = 0.0
  private(set) var micStatus = ""
  @ObservationIgnored private var monitorInput: Task<Void, Never>?
  @ObservationIgnored private var lastFrame: ContinuousClock.Instant?
  @ObservationIgnored private var lastSignal: ContinuousClock.Instant?
  @ObservationIgnored private var lastReceipt: ContinuousClock.Instant?
  @ObservationIgnored private var peakSinceUpdate = 0
  @ObservationIgnored private var meterTime = ContinuousClock.now
  private var stopReason: String?
  var ending = false
  var hasLive: Bool { file("Live") != nil }
  var canStart: Bool { online && !connectingVoice && !ending }
  private var room = ""
  private var last: [String: JotValue] = [:]
  private var wantsMic = false
  // A microphone permission prompt has no server session yet. A typed
  // start does, even if the provider hasn't returned ready.
  private var startSent = false
  private var spoken = ""
  private var spokenIndex = -1
  private var turn = UUID()
  @ObservationIgnored private let audio = VoiceAudio()
  @ObservationIgnored private var deviceHost: JotModel?
  @ObservationIgnored private var socket: URLSessionWebSocketTask?
  @ObservationIgnored private var client: URLSession?
  @ObservationIgnored private var runner: Task<Void, Never>?
  @ObservationIgnored private var writer: Task<Void, Never>?
  @ObservationIgnored private var pending: [URLSessionWebSocketTask.Message] = []

  init() {
    do {
      let model = try JotSession(onEffect: { [weak self] effect in self?.effect(effect) })
      surface = model
      if file("Pairing") != nil { mode = .shared }
      if let sample = file("Example") { _ = model.replaceProps(sample.object) }
    } catch { message = "Couldn’t load the Jot model." }
  }

  private func file(_ name: String) -> JotValue? {
    guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else { return nil }
    return try? JSONDecoder().decode(JotValue.self, from: data)
  }

  func select(_ value: VoiceMode) {
    if mode == value { return }
    stop()
    room = ""
    last = [:]
    draft = ""
    caption = ""
    revision = 0
    mode = value
    message = live ? "Connecting to the voice server…" : "Connecting to your demo…"
    if let sample = file("Example") { _ = surface?.replaceProps(sample.object) }
    start()
  }

  // The device room is isolated from both network rooms and survives
  // switching modes or backgrounding while this process remains alive.
  private func local(_ request: JotValue? = nil) {
    do {
      if deviceHost == nil { deviceHost = try JotModel() }
      guard let deviceHost else { throw JotFailure.unavailable }
      var input: [String: JotValue] = ["type": .string("open")]
      if let request {
        input = ["type": .string("change"), "request": request]
      }
      let event = try deviceHost.send("voice.demo", input)
      if event["type"].text == "error" {
        message = event["message"].text
        return
      }
      try show(event["frame"])
    } catch {
      offline()
      message = "Couldn’t open your on-device demo."
      status = "Unavailable"
    }
  }

  func start() {
    guard runner == nil else { return }
    if mode == .device {
      local()
      return
    }
    let config = file(live ? "Live" : "Pairing")
    let address = config?["url"].text ?? (live ? "" : "ws://127.0.0.1:4317/session")
    guard let url = URL(string: address), let host = url.host else {
      status = "Offline"
      return
    }
    let setup = URLSessionConfiguration.ephemeral
    setup.timeoutIntervalForRequest = 10
    setup.waitsForConnectivity = false
    setup.httpShouldSetCookies = false
    setup.urlCache = nil
    let connection: URLSession
    if live {
      guard url.scheme == "wss",
        let cert = Bundle.main.url(forResource: "VoiceServer", withExtension: "cer"),
        let bytes = try? Data(contentsOf: cert)
      else {
        status = "Pair again"
        return
      }
      connection = URLSession(
        configuration: setup, delegate: VoiceTrust(host: host, certificate: bytes),
        delegateQueue: nil)
    } else {
      connection = URLSession(configuration: setup)
    }
    client = connection
    status = "Connecting…"
    runner = Task { [weak self] in
      var delay = 1
      while !Task.isCancelled {
        guard let self else { return }
        let task = connection.webSocketTask(with: url)
        task.maximumMessageSize = 1024 * 1024
        socket = task
        task.resume()
        do {
          while !Task.isCancelled {
            let part = try await task.receive()
            guard socket === task else { return }
            guard case .string(let raw) = part else { continue }
            let value = try JSONDecoder().decode(JotValue.self, from: Data(raw.utf8))
            switch value["type"].text {
            case "hello":
              guard value["live"] == .bool(live) else { throw JotFailure.invalidResponse }
              if value["pair"] == .bool(true) {
                emit(["type": .string("join"), "token": config?["token"] ?? .string("")])
              }
            case "screen":
              try show(value["frame"])
              delay = 1
            case "denied":
              offline()
              status = "Pair again"
              message = "The pairing code was declined."
              task.cancel(with: .goingAway, reason: nil)
              return
            case "error": message = value["message"].text
            default: if live { handle(value) }
            }
          }
        } catch {
          guard socket === task && !Task.isCancelled else { return }
          offline()
          status = "Reconnecting…"
          message =
            live
            ? "Start the live server on your Mac or switch to Demo."
            : "Keep the Mac on the same Wi-Fi, or use On this iPhone."
          task.cancel(with: .goingAway, reason: nil)
          try? await Task.sleep(for: .seconds(delay))
          delay = min(6, delay * 2)
        }
      }
    }
  }

  private func show(_ frame: JotValue) throws {
    let incoming = frame["session"].text
    guard frame["version"] == .int(1), !incoming.isEmpty,
      let rev = frame["screen"]["revision"].integer, rev > 0
    else { throw JotFailure.invalidResponse }
    if incoming == room && rev < revision { return }
    let props = frame["screen"].object
    guard props["blocks"]?.values.count ?? 999 <= 6,
      surface?.replaceProps(props) == true
    else { throw JotFailure.invalidResponse }
    revision = rev
    room = incoming
    last = props
    status = mode == .device ? "Ready" : "Connected"
    online = true
    message = frame["reply"].text
  }

  private func offline() {
    socket = nil
    writer?.cancel()
    writer = nil
    pending.removeAll()
    resetAudio()
    online = false
    if !last.isEmpty {
      var cached = last
      cached["enabled"] = .bool(false)
      _ = surface?.replaceProps(cached)
    }
  }

  func stop() {
    runner?.cancel()
    runner = nil
    socket?.cancel(with: .goingAway, reason: nil)
    client?.invalidateAndCancel()
    client = nil
    offline()
  }

  private func queue(_ packet: URLSessionWebSocketTask.Message) {
    guard let task = socket else { return }
    guard pending.count < 90 else {
      task.cancel(with: .goingAway, reason: nil)
      return
    }
    pending.append(packet)
    guard writer == nil else { return }
    writer = Task { [weak self] in
      guard let self else { return }
      do {
        while !pending.isEmpty && socket === task && !Task.isCancelled {
          let next = pending.removeFirst()
          try await task.send(next)
        }
      } catch { task.cancel(with: .goingAway, reason: nil) }
      if socket === task { writer = nil }
    }
  }

  private func emit(_ obj: [String: JotValue]) {
    guard let data = try? JSONEncoder().encode(JotValue.object(obj)) else { return }
    queue(.string(String(decoding: data, as: UTF8.self)))
  }

  private func change(_ action: [String: JotValue]) {
    guard online else { return }
    let update: JotValue = .object([
      "session": .string(room), "revision": .int(revision), "action": .object(action),
    ])
    if mode == .device {
      local(update)
    } else {
      emit(["type": .string("change"), "request": update])
    }
  }

  private func effect(_ effect: JotValue) {
    let args = effect["args"].values
    guard effect["action"].text == "server.post", args.count >= 2, args[1].integer == revision
    else { return }
    if args[0].text == "/tap", args.count == 4 {
      change(["op": .string("tap"), "block": args[2], "row": args[3]])
    } else if args[0].text == "/undo", args.count == 2 {
      change(["op": .string("undo")])
    } else if args[0].text == "/clear", args.count == 2 {
      change(["op": .string("clear")])
    }
  }

  func send(_ text: String) {
    let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !input.isEmpty && canStart else { return }
    guard input.unicodeScalars.count <= 600,
      !input.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
    else {
      message = "Keep the request on one line with up to 600 characters."
      return
    }
    draft = ""
    let command = input.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".!"))
    if ["clear", "clear screen", "clear the screen", "clear ui", "clear the ui", "start over"]
      .contains(command)
    {
      change(["op": .string("clear")])
      return
    }
    if !live {
      change(["op": .string("turn"), "text": .string(input)])
      return
    }
    if talking {
      emit(["type": .string("text"), "text": .string(input)])
    } else {
      connectingVoice = true
      startSent = true
      message = "Starting Soniox…"
      emit(["type": .string("start"), "text": .string(input)])
    }
  }

  func beginVoice() async {
    guard live, canStart, !talking else { return }
    let id = UUID()
    turn = id
    connectingVoice = true
    #if JOT_TEST_AUDIO && targetEnvironment(simulator)
      let approved = file("Live")?["url"].text == "wss://127.0.0.1:4818/session"
    #else
      let approved = await AVAudioApplication.requestRecordPermission()
    #endif
    guard turn == id && live && online else { return }
    guard approved else {
      connectingVoice = false
      message = "Microphone access is off. You can still type."
      return
    }
    wantsMic = true
    startSent = true
    message = "Starting Soniox…"
    emit(["type": .string("start")])
  }

  // A started audio engine is not evidence that samples are flowing.
  // Track phone capture and the bridge's post-send acknowledgement separately.
  private func captured(_ data: Data, turn id: UUID) {
    guard turn == id, recording, !data.isEmpty, data.count.isMultiple(of: 2) else { return }
    let now = ContinuousClock.now
    let peak = data.withUnsafeBytes { bytes -> Int in
      var value = 0
      for offset in stride(from: 0, to: bytes.count, by: 2) {
        let sample = Int16(
          littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: Int16.self))
        value = max(value, abs(Int(sample)))
      }
      return value
    }
    if peak > 0 { lastSignal = now }
    if lastFrame == nil {
      micStatus = "Sending audio…"
      lastReceipt = now
    }
    lastFrame = now
    queue(.data(data))
    peakSinceUpdate = max(peakSinceUpdate, peak)
    if now - meterTime >= .milliseconds(80) {
      inputLevel = min(1, sqrt(Double(peakSinceUpdate) / 6000))
      peakSinceUpdate = 0
      meterTime = now
    }
  }

  private func watchInput(_ id: UUID) {
    micStatus = "Starting microphone…"
    var started = ContinuousClock.now
    var retried = false
    monitorInput = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        guard let self, turn == id, recording else { return }
        let now = ContinuousClock.now
        let stalled = now - (lastFrame ?? started) > .seconds(2)
        let silent = now - (lastSignal ?? started) > .seconds(4)
        if stalled || silent {
          inputLevel = 0
          if !retried {
            do {
              try audio.retryInput()
              retried = true
              started = .now
              lastSignal = nil
              lastFrame = nil
              lastReceipt = nil
              micStatus = "Restarting microphone…"
              continue
            } catch { /* The alternate route was already tried or is unavailable. */  }
          }
          stopWithError(
            stalled
              ? "The iPhone stopped sending microphone samples. Check your audio input and try again."
              : "The iPhone microphone is silent. Check your input or disconnect your headset and try again."
          )
          return
        }
        if let lastReceipt, now - lastReceipt > .seconds(5) {
          stopWithError(
            "The iPhone captured audio, but the Mac didn’t confirm it. Check the live server and Wi-Fi."
          )
          return
        }
      }
    }
  }

  private func stopWithError(_ text: String) {
    endVoice()
    stopReason = text
    message = text
  }

  func endVoice() {
    guard live, talking || connectingVoice, !ending else { return }
    let requested = startSent
    pending.removeAll {
      if case .data = $0 { return true }
      return false
    }
    resetAudio()
    if requested {
      ending = true
      emit(["type": .string("stop")])
    }
    message = "Conversation stopped."
  }

  private func resetAudio() {
    turn = UUID()
    monitorInput?.cancel()
    monitorInput = nil
    lastFrame = nil
    lastSignal = nil
    lastReceipt = nil
    peakSinceUpdate = 0
    inputLevel = 0
    micStatus = ""
    stopReason = nil
    audio.end()
    connectingVoice = false
    wantsMic = false
    startSent = false
    recording = false
    talking = false
    ending = false
    spoken = ""
    spokenIndex = -1
    caption = ""
  }

  private func handle(_ event: JotValue) {
    let key = event["type"].text
    if key == "ended" {
      let error = event["message"].text
      let reason = stopReason
      resetAudio()
      message = reason ?? (error.isEmpty ? "Conversation ended." : error)
      return
    }
    guard !ending else { return }
    if key == "ready", connectingVoice, startSent {
      guard event["inHz"].integer == 16_000, event["outHz"].integer == 24_000 else {
        stopWithError("This server uses a different audio format.")
        return
      }
      let id = turn
      do {
        try audio.start(
          record: wantsMic,
          bytes: { [weak self] data in
            DispatchQueue.main.async { [weak self] in self?.captured(data, turn: id) }
          },
          position: { [weak self] index, position, done in
            self?.emit([
              "type": .string("position"), "output_index": .int(index),
              "played_s": .decimal(position), "done": .bool(done),
            ])
          })
        talking = true
        recording = wantsMic
        connectingVoice = false
        if recording { watchInput(id) }
        message =
          recording ? "Try saying “Make a shopping list.”" : "Connected to Soniox. Microphone off."
      } catch {
        talking = true
        stopWithError("Couldn’t start audio. Check the device audio settings.")
      }
      return
    }
    guard talking else { return }
    if key == "input_level", recording, lastFrame != nil, let peak = event["peak"].integer {
      lastReceipt = .now
      micStatus = peak == 0 ? "Mac receiving silence" : "Mac receiving audio"
      return
    }
    if key == "user_hearing" {
      let words = event["final"].text + event["nonfinal"].text
      if !words.isEmpty { caption = words }
    }
    if key == "user_input" { caption = event["text"].text }
    if key == "agent_output_start" {
      spoken = ""
      spokenIndex = event["output_index"].integer ?? -1
    }
    if event["output_index"].integer == spokenIndex {
      if key == "agent_output_text" { spoken = String((spoken + event["text"].text).suffix(4096)) }
      if key == "agent_output_text_end" || key == "agent_output_heard" {
        spoken = event["text"].text
      }
      if !spoken.isEmpty { message = spoken }
    }
    do { try audio.accept(event) } catch {
      stopWithError("The audio reply could not be played.")
    }
  }
}
