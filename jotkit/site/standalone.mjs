import { bytes, openDemo } from './demo.mjs'
import { systemTheme } from '../host/appearance.mjs'

systemTheme()
const boot = JSON.parse(document.getElementById('payload').textContent)
const app = document.querySelector('#app')
app.dataset.sample = boot.id
openDemo(bytes(boot.wasm), boot.program).then(demo => demo.attach(app)).catch(e => {
  app.textContent = e.message
})
