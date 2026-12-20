// Browser protocol test. Both ends are local. Replace getUserMedia before
// loading the page, and only use Web Audio's synthetic track and silence.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { WebSocketServer } = require('ws')
const build = resolve(process.argv[2] || 'build')
const html = readFileSync(join(build, 'Jot Voice.html'))
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end()
  res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'})
  res.end(html)
})
const sockets = new WebSocketServer({server,path:'/session'})
const messages=[], issues=[]
let client, revision=1, audioPackets=0, confirmAudio=true
const send = data => client.send(JSON.stringify(data))
const frame = () => send({type:'screen', frame:{
  session:'local-browser-test',version:1,ai:true,voice:true,reply:'Ready for a request.',
  screen:{enabled:true, revision,canUndo:false,title:revision===1?'Sunday hike':'Pizza night',
    blocks:[{id:0, kind:'counter', heading:'Guests', value:revision-1, rows:[],body:''}]},
}})
sockets.on('connection', ws => {
  client=ws
  send({type:'hello',pair:true,live:true})
  ws.on('message', (data,binary) => {
    if (binary) {
      if (data.length !== 640) issues.push('Unexpected audio packet length')
      audioPackets++
      if (confirmAudio && audioPackets % 5 === 1) {
        let peak=0
        for (let i=0; i<data.length; i+=2) peak=Math.max(peak, Math.abs(data.readInt16LE(i)))
        send({type:'input_level',peak})
      }
      return
    }
    const msg=JSON.parse(String(data))
    messages.push(msg)
    if (msg.type==='join') {
      if (msg.token==='demo-only') frame()
      else { send({type:'denied'}); client.close() }
    }
    if (msg.type==='start' && msg.text!=='Delayed') send({type:'ready',inHz:16000,outHz:24000})
    if (msg.type==='stop') send({type:'ended'})
    if (msg.type==='change') { revision++;frame() }
  })
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const url='http://127.0.0.1:'+server.address().port+'/'
const browser=await chromium.launch({
  executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args:['--use-fake-device-for-media-stream','--mute-audio'],
})
const until=async (condition,label) => {
  const end=Date.now()+5000
  while (!condition()) {
    if (Date.now()>end) throw Error('Timed out waiting for '+label)
    await wait(20)
  }
}
const starts=()=>messages.filter(m=>m.type==='start')
const reports=id=>messages.filter(m=>m.type==='position'&&m.output_index===id)
const finals=id=>reports(id).filter(m=>m.done)
function play(index, seconds) {
  const post=(type, extra={})=>send({type:'agent_output_'+type,output_index:index,...extra})
  post('start')
  post('text',{text:'Hello'})
  post('text_end',{text:'Hello from the test.'})
  post('audio',{audio:Buffer.alloc(Math.round(seconds*48000)).toString('base64')})
  post('end')
}
try {
  const p=await browser.newPage({viewport:{width:390,height:844},colorScheme:'dark',permissions:[]})
  p.setDefaultTimeout(5000)
  p.on('pageerror',e=>issues.push(e.message))
  p.on('request',r=>{if(r.url()!==url && !r.url().startsWith('blob:') && !r.url().startsWith('data:'))issues.push('Unexpected request')})
  await p.addInitScript(()=>{
    window.requests=0
    window.deny=false
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async () => {
      window.requests++
      if(window.deny) throw new DOMException('Denied','NotAllowedError')
      const source=new AudioContext()
      const output=source.createMediaStreamDestination()
      const silent=source.createConstantSource()
      silent.offset.value=0
      window.tone=silent
      silent.connect(output)
      silent.start()
      await source.resume()
      window.testStream=output.stream
      window.testInput=source
      return output.stream
    }})
  })
  const tap = name => p.getByRole('button',{name,exact:true}).click()
  const see = name => p.getByText(name,{exact:true}).first().waitFor()
  const typed = async text => {
    await p.getByLabel('Request',{exact:true}).fill(text)
    await tap('Send')
    await see('Send to Soniox?')
  }
  await p.goto(url)
  await p.getByLabel('Pairing code').fill('demo-only')
  await tap('Connect')
  await see('Sunday hike')
  assert.equal(starts().length,0)
  await tap('Start voice')
  await tap('Cancel')
  await typed('Make a plan')
  await tap('Cancel')
  assert.equal(starts().length,0)
  assert.equal(await p.evaluate(()=>window.requests),0)
  await typed('Delayed')
  await tap('Send request')
  await see('Starting Soniox…')
  await tap('End conversation')
  await see('Conversation ended.')
  await typed('Update the plan')
  await tap('Send request')
  await see('Connected to Soniox.')
  assert.equal(starts().length,2)
  assert.equal(await p.evaluate(()=>window.requests),0)
  assert.equal(audioPackets,0)
  assert.equal(starts()[1].text,'Update the plan')
  send({type:'user_input',text:'Update the plan'})
  await see('Update the plan')
  revision=2
  frame()
  await see('Pizza night')
  play(0,.35)
  await see('Hello from the test.')
  await until(()=>finals(0).length,'playback finished')
  assert(Math.abs(finals(0)[0].played_s-.35)<.01)
  play(3,1.3)
  await until(()=>reports(3).some(r=>r.played_s>.05),'output in progress')
  send({type:'agent_output_cancel',output_index:3})
  send({type:'agent_output_heard',output_index:3,text:'Hello'})
  await see('Hello')
  await until(()=>finals(3).length,'playback cancelled')
  assert(finals(3)[0].played_s>0&&finals(3)[0].played_s<1.3)
  send({type:'agent_output_cancel',output_index:3})
  await tap('Increase Guests')
  await until(()=>messages.some(m=>m.type==='change'&&m.request.revision===2),'forwarded new control')
  await tap('End conversation')
  await see('Conversation ended.')
  assert.equal(finals(3).length,1)
  assert.equal(finals(0).length,1)
  await p.evaluate(()=>window.deny=true)
  await tap('Start voice')
  await p.locator('#confirm-start').click()
  await see('Microphone access is off. You can still type.')
  assert.equal(starts().length,2)
  await p.evaluate(()=>window.deny=false)
  await tap('Start voice')
  await p.locator('#confirm-start').click()
  await see('Listening…')
  send({type:'user_hearing',final:'Set',nonfinal:' a'})
  await see('Set a')
  send({type:'user_hearing',final:'Set',nonfinal:' two'})
  await see('Set two')
  await until(()=>audioPackets>=3,'synthetic microphone')
  await see('Server receiving silence')
  const meter=p.getByLabel('Microphone level')
  assert.equal(await meter.isVisible(),true)
  assert.equal(await meter.evaluate(el=>el.value),0)
  await p.evaluate(()=>window.tone.offset.value=0.08)
  await see('Server receiving audio')
  await p.waitForFunction(()=>document.getElementById('level').value>0.4)
  send({type:'user_hearing',final:'',nonfinal:''})
  await see('Set two')
  assert.equal(starts().length,3)
  assert.equal(starts()[2].text,undefined)
  if (process.env.VOICE_ROOT) await p.screenshot({path:join(process.env.VOICE_ROOT,'web-voice-test.png')})
  await p.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await see('Conversation ended.')
  assert.equal(await p.evaluate(()=>window.testStream.getTracks().every(t=>t.readyState==='ended')),true)
  await p.evaluate(()=>window.testInput.close())
  const count=audioPackets
  await wait(125)
  assert.equal(audioPackets,count)
  assert.equal(messages.filter(m=>m.type==='stop').length,3)
  assert.equal(await meter.isVisible(),false)
  assert.equal(await meter.evaluate(el=>el.value),0)
  confirmAudio=false
  await p.evaluate(()=>Object.defineProperty(document,'hidden',{value:false}))
  await tap('Start voice')
  await p.locator('#confirm-start').click()
  await see('Sending audio…')
  await p.getByText('The server didn’t confirm audio. Check your connection and try again.').waitFor({timeout:8500})
  assert.equal(await meter.isVisible(),false)
  assert.equal(await p.evaluate(()=>window.testStream.getTracks().every(t=>t.readyState==='ended')),true)
  await p.evaluate(()=>window.testInput.close())
  assert.deepEqual(issues,[])
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  console.log('PASS synthetic voice, cancel, permission denial, typed start/stop, captions, UI, playback and backgrounding.')
} finally {
  await browser.close()
  for(const ws of sockets.clients) ws.terminate()
  sockets.close()
  server.close()
}
