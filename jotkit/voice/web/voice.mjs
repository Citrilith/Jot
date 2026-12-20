// Only a user action in an authenticated live room can reach begin().
let conversation, permission, deadline, spoken = '', outputIndex = -1
function voiceControls() {
  const busy = !!conversation
  const active = conversation?.ready && !conversation?.stopping
  $('privacy').hidden = !live || !online
  const recording = Boolean(active && conversation.microphone)
  $('level').hidden = !recording
  if (!recording) $('level').value = 0
  $('privacy').textContent = recording
    ? conversation.micStatus || 'Starting microphone…'
    : busy ? 'Soniox · Microphone off' : 'Soniox stores requests and Jot screen data. Charges may apply.'
  $('privacy').dataset.recording = String(recording)
  $('talk').hidden = !live
  $('talk').textContent = busy ? 'Stop' : 'Talk'
  $('talk').setAttribute('aria-label', busy ? 'End conversation' : 'Start voice')
  $('talk').dataset.stop = String(busy)
  $('talk').disabled = !online || Boolean(conversation?.stopping)
  if (live && busy && !active) $('submit').disabled = true
  $('mode').hidden = Boolean(offline)
}

function authorize(text = null) {
  if (!live || !online || conversation || permission) return
  permission = { text }
  $('confirm-title').textContent = text ? 'Send to Soniox?' : 'Start voice with Soniox?'
  $('confirm-details').textContent = (text
    ? 'Your typed request and this Jot screen will go to Soniox. The microphone will stay off. '
    : 'The browser will request microphone access. Your voice and this Jot screen will go to Soniox. ')
    + 'Soniox stores the conversation. Charges may apply. Press Stop to end it.'
  $('confirm-start').textContent = text ? 'Send request' : 'Start voice'
  $('confirm').returnValue = 'cancel'
  $('confirm').showModal()
}

async function begin(text) {
  if (!live || !online || conversation || document.hidden) return
  const chat = { ready:false, sent:false, stopping:false, microphone:!text }
  conversation = chat
  controls()
  info(text ? 'Preparing audio…' : 'Waiting for microphone permission…')
  try {
    chat.audio = new VoiceAudio(
      (index, seconds, done) => {
        if (chat === conversation && chat.ready) {
          write({type:'position',output_index:index,played_s:seconds,done})
        }
      },
      bytes => {
        if (chat !== conversation || !chat.ready || chat.stopping) return
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64000) {
          return stopVoice('The connection is too slow for live audio.')
        }
        ws.send(bytes)
        captureLevel(chat,bytes)
      },
      reason => { if (chat === conversation) stopVoice(reason) },
    )
    await chat.audio.prepare(!text)
    if (chat !== conversation || !online || document.hidden) return
    info('Starting Soniox…')
    chat.sent = write(text ? {type:'start',text} : {type:'start'})
    if (!chat.sent) return finishVoice('Voice needs a network connection.')
    if (text && $('draft').value.trim() === text) $('draft').value = ''
    deadline = setTimeout(() => stopVoice('The voice server took too long.'), 24000)
  } catch (err) {
    if (chat === conversation) {
      finishVoice(err.name === 'NotAllowedError'
        ? 'Microphone access is off. You can still type.'
        : 'Audio could not start. Check the browser audio settings.')
    }
  }
}

function captureLevel(chat,bytes) {
  const now = performance.now()
  if (!chat.lastFrame) {
    chat.micStatus = 'Sending audio…'
    chat.confirmed = now
    voiceControls()
  }
  chat.lastFrame = now
  const samples = new DataView(bytes)
  for (let i = 0; i < bytes.byteLength; i += 2) {
    chat.peak = Math.max(chat.peak,Math.abs(samples.getInt16(i,true)))
  }
  if (now >= chat.nextMeter) {
    $('level').value = Math.min(1,Math.sqrt(chat.peak / 6000))
    chat.nextMeter = now + 80
    chat.peak = 0
  }
}

function watchMicrophone(chat) {
  const start = performance.now()
  chat.peak = chat.nextMeter = 0
  chat.monitor = setInterval(() => {
    if (chat !== conversation || chat.stopping) return
    const now = performance.now()
    if (now - (chat.lastFrame || start) > 3500) {
      stopVoice('Microphone samples stopped. Check your browser input and try again.')
    } else if (chat.confirmed && now - chat.confirmed > 5000) {
      stopVoice('The server didn’t confirm audio. Check your connection and try again.')
    }
  },250)
}

function stopVoice(message = 'Conversation stopped.') {
  const chat = conversation
  if (!chat || chat.stopping) return
  chat.stopping = true
  clearInterval(chat.monitor)
  if (message !== 'Conversation stopped.') chat.problem = message
  chat.audio?.close()
  if (!chat.sent) return finishVoice(message)
  clearTimeout(deadline)
  info(message)
  controls()
  if (write({type:'stop'})) {
    deadline = setTimeout(() => ws?.close(), 6000)
  } else finishVoice(message)
}

function finishVoice(message) {
  clearTimeout(deadline)
  clearInterval(conversation?.monitor)
  const audio = conversation?.audio
  conversation = null
  audio?.close()
  spoken = ''
  outputIndex = -1
  $('caption').textContent = ''
  if (message) info(message)
  controls()
}

function voiceEvent(msg) {
  if (!live || !conversation) return
  if (msg.type === 'ended') return finishVoice(conversation.problem || msg.message || 'Conversation ended.')
  if (conversation.stopping) return
  if (msg.type === 'ready' && conversation.sent && !conversation.ready) {
    clearTimeout(deadline)
    if (msg.inHz !== 16000 || msg.outHz !== 24000) return stopVoice('Incompatible audio format.')
    conversation.ready = true
    if (conversation.microphone) watchMicrophone(conversation)
    try { conversation.audio.start() }
    catch { return stopVoice('Audio could not start.') }
    info(conversation.microphone ? 'Listening…' : 'Connected to Soniox.')
    controls()
    return
  }
  if (!conversation.ready) return
  if (msg.type === 'input_level' && conversation.microphone && conversation.lastFrame &&
      Number.isInteger(msg.peak) && msg.peak >= 0 && msg.peak <= 32768) {
    conversation.confirmed = performance.now()
    const label = msg.peak === 0 ? 'Server receiving silence' : 'Server receiving audio'
    if (conversation.micStatus !== label) {
      conversation.micStatus = label
      voiceControls()
    }
    return
  }
  if (msg.type === 'user_hearing' && (msg.final || msg.nonfinal)) $('caption').textContent = msg.final + msg.nonfinal
  if (msg.type === 'user_input') $('caption').textContent = msg.text
  if (msg.type === 'agent_output_start' && msg.output_index > outputIndex) {
    outputIndex = msg.output_index
    spoken = ''
  }
  if (msg.output_index === outputIndex) {
    if (msg.type === 'agent_output_text') spoken = (spoken + msg.text).slice(-4096)
    if (['agent_output_text_end','agent_output_heard'].includes(msg.type)) spoken = msg.text
    if (msg.type === 'agent_output_heard' || msg.type.startsWith('agent_output_text')) {
      info(spoken || 'Listening…')
    }
  }
  try { conversation.audio.accept(msg) }
  catch { stopVoice('The voice reply could not be played.') }
}

$('talk').onclick = () => conversation ? stopVoice() : authorize()
$('confirm').onclose = () => {
  const pending = permission
  permission = null
  if (pending && $('confirm').returnValue === 'start') begin(pending.text)
}
function leaveVoice() {
  permission = null
  if ($('confirm').open) $('confirm').close('cancel')
  stopVoice()
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) leaveVoice()
})
addEventListener('pagehide', leaveVoice)
