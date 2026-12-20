// This function is loaded as an AudioWorklet after the user has chosen
// Start voice. A partial sample is carried over to the next render quantum.
function defineMicrophone() {
  class Mono16 extends AudioWorkletProcessor {
    constructor() {
      super()
      this.width = sampleRate / 16000
      this.step = this.width
      this.sum = 0
      this.view = new DataView(new ArrayBuffer(640))
      this.offset = 0
    }
    process(inputs) {
      const channels = inputs[0]
      if (!channels.length) return true
      for (let i = 0; i < channels[0].length; i++) {
        let sample = 0
        for (const c of channels) sample += c[i] / channels.length
        let left = 1
        while (left > 1e-8) {
          const size = Math.min(left, this.step)
          this.sum += sample * size
          left -= size
          this.step -= size
          if (this.step < 1e-8) {
            const value = Math.round(this.sum * 32768 / this.width)
            this.view.setInt16(this.offset, Math.max(-32768, Math.min(32767, value)), true)
            this.offset += 2
            if (this.offset === this.view.byteLength) {
              const bytes = this.view.buffer
              this.port.postMessage(bytes, [bytes])
              this.view = new DataView(new ArrayBuffer(640))
              this.offset = 0
            }
            this.step = this.width
            this.sum = 0
          }
        }
      }
      return true
    }
  }
  registerProcessor('jot-mono', Mono16)
}

// Audio remains local until the server has acknowledged a user-initiated
// start. Each output has its own clock and final playback report.
class VoiceAudio {
  constructor(sendPosition, sendBytes, fail) {
    this.ctx = new AudioContext({latencyHint:'interactive'})
    this.position = sendPosition
    this.sendBytes = sendBytes
    this.fail = fail
    this.queue = []
    this.newest = -1
    this.closed = false
  }

  async prepare(microphone) {
    await this.ctx.resume()
    if (this.closed) return
    if (microphone) {
      if (!navigator.mediaDevices?.getUserMedia || !this.ctx.audioWorklet) {
        throw Error('Voice capture requires a secure local browser.')
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount:1, echoCancellation:true, noiseSuppression:true, autoGainControl:true },
        video: false,
      })
      if (this.closed) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      this.stream = stream
      for (const t of stream.getAudioTracks()) {
        t.enabled = false
        t.onended = () => { if (!this.closed) this.fail('The microphone disconnected.') }
      }
      const module = new Blob(['(', defineMicrophone.toString(), ')()'], {type:'text/javascript'})
      const url = URL.createObjectURL(module)
      try {
        await this.ctx.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      if (this.closed) return
      this.capture = new AudioWorkletNode(this.ctx, 'jot-mono')
      this.input = this.ctx.createMediaStreamSource(stream)
      this.capture.port.onmessage = ({data}) => {
        if (!this.closed) this.sendBytes(data)
      }
      this.capture.onprocessorerror = () => {
        if (!this.closed) this.fail('Microphone input stopped.')
      }
    }
  }

  start() {
    if (this.closed) return
    if (this.stream) {
      for (const t of this.stream.getAudioTracks()) t.enabled = true
      this.input.connect(this.capture)
      // The worklet emits only silence to the output.
      this.capture.connect(this.ctx.destination)
    }
    this.timer = setInterval(() => this.tick(), 40)
  }

  accept(msg) {
    const id = msg.output_index
    if (!Number.isSafeInteger(id) || id < 0 || this.closed) return
    if (msg.type === 'agent_output_start') {
      if (id <= this.newest) return
      if (this.queue.length >= 8) throw Error('Too many pending replies')
      this.newest = id
      const gain = this.ctx.createGain()
      gain.connect(this.ctx.destination)
      this.queue.push({id, gain, buffers:[], segments:[], samples:0,
        ended:false, cancelled:false, last:0, played:0, until:0})
      return
    }
    const entry = this.queue.find(x => x.id === id)
    if (!entry || entry.cancelled) return
    switch (msg.type) {
      case 'agent_output_audio': {
        if (entry.ended) return
        const bytes = from64(msg.audio)
        if (!bytes.length || bytes.length % 2) throw Error('Invalid PCM')
        const samples = bytes.length / 2
        if (entry.samples + samples > 24000 * 180) throw Error('Oversize reply')
        const buffer = this.ctx.createBuffer(1, samples, 24000)
        const dest = buffer.getChannelData(0)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < samples; i++) dest[i] = view.getInt16(i*2, true) / 32768
        entry.samples += samples
        entry.buffers.push(buffer)
        break
      }
      case 'agent_output_end':
        entry.ended = true
        break
      case 'agent_output_cancel': {
        entry.cancelled = true
        entry.buffers.length = 0
        const now = this.ctx.currentTime
        const playing = entry.segments.some(s => s.start <= now && s.end > now)
        entry.until = playing ? now + .024 : now
        entry.gain.gain.setValueAtTime(1, now)
        entry.gain.gain.linearRampToValueAtTime(0, entry.until)
        for (const s of entry.segments) {
          if (s.end > now) s.source.stop(entry.until)
        }
        break
      }
      default: return
    }
    this.schedule()
    this.tick()
  }

  schedule() {
    let cursor = this.ctx.currentTime + .008
    for (const entry of this.queue) {
      if (entry.cancelled) {
        cursor = Math.max(cursor, entry.until)
        continue
      }
      if (!entry.until && !entry.ended && entry.samples < 7200) return
      cursor = Math.max(cursor, entry.until)
      for (const buffer of entry.buffers) {
        const source = this.ctx.createBufferSource()
        source.buffer = buffer
        source.connect(entry.gain)
        source.start(cursor)
        entry.segments.push({ source, start:cursor, end:cursor + buffer.duration })
        cursor += buffer.duration
        entry.until = cursor
      }
      entry.buffers.length = 0
      if (!entry.ended) return
    }
  }

  sampleTime() {
    const stamp = this.ctx.getOutputTimestamp?.().contextTime
    if (Number.isFinite(stamp) && stamp > 0) return stamp
    return Math.max(0, this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0))
  }

  tick(stopping = false) {
    const time = this.sampleTime()
    const now = performance.now()
    for (const entry of this.queue) {
      const end = entry.cancelled ? Math.min(entry.until, time) : time
      const played = entry.segments.reduce((t, s) => t + Math.max(0, Math.min(end, s.end) - s.start), 0)
      entry.played = Math.max(entry.played, played)
      const done = stopping || ((entry.ended || entry.cancelled) && time >= entry.until)
      if (done || (entry.played > 0 && now - entry.last >= 230)) {
        this.position(entry.id, entry.played, done)
        entry.last = now
      }
      if (done) {
        entry.finished = true
        entry.gain.disconnect()
      }
    }
    this.queue = this.queue.filter(x => !x.finished)
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    if (this.capture) {
      this.capture.port.close()
      this.capture.disconnect()
      this.input?.disconnect()
    }
    if (this.stream) for (const t of this.stream.getTracks()) t.stop()
    this.tick(true)
    this.ctx.close().catch(() => {})
  }
}
