import { readFileSync, writeFileSync } from 'node:fs'
import { host, badge } from '../../citrilith/bundle.mjs'
const read = (file, enc='utf8')=>readFileSync(new URL(file,import.meta.url),enc)
const script = read('../../host/wasm.mjs')+'\n'+read('../../../packages/compiler/dist/jotkit/host/dom.mjs')
const html = read('index.html')
  .replace('/* HOST */',()=>host+'\n'+badge)
  .replace('/* BRIDGE */',()=>script.replace(/<\/script/gi,'<\\/script'))
  .replace('/* APP */',()=>read('client.mjs').replace('/* LIVE */',()=>read('voice.mjs')))
  .replace('/* AUDIO */',()=>read('audio.mjs'))
  .replace('%%JOT_WASM%%',()=>read('../build/web/screen.wasm','base64'))
  .replace('%%DEMO_WASM%%',()=>read('../build/web/demo.wasm','base64'))
writeFileSync(process.argv[2],html)
