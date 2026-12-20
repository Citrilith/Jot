import { hydrateWhen, wasmScreen } from '../host/lazy.mjs'

declare const root:HTMLElement
const auto = hydrateWhen(root,wasmScreen('/screen.wasm'),{when:'interaction'})
auto.app?.resize()
auto.start().then(app=>app.replaceProps({name:'Ada'}))
auto.dispose()

const local = hydrateWhen(root,async ({signal})=>({
  send:(n:number)=>signal.aborted ? 0 : n+1,
  hydrate:(_root,send:(n:number)=>number)=>({count:send(1),dispose(){}}),
}))
local.app?.count.toFixed()
// @ts-expect-error only supported wake conditions are accepted
hydrateWhen(root,wasmScreen('/other.wasm'),{when:'scroll'})
