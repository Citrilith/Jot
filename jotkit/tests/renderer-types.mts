import { mountRenderer, defineRenderer, createRenderers } from '../host/renderers.mjs'
import { canvasRenderer } from '../host/canvas.mjs'

declare const el:HTMLElement
const definition = defineRenderer({
  props:{name:'string', id:'integer', high:'boolean'},
  events:{choose:'integer',rename:'string'},
  mount(owner) {
    owner.emit('rename',owner.props.name)
    owner.emit('choose',owner.props.id)
    // @ts-expect-error a trigger cannot send a string as an integer event
    owner.emit('choose',owner.props.name)
    // @ts-expect-error events are restricted to the declared set
    owner.emit('other','anything')
    // @ts-expect-error properties are immutable
    owner.props.name = 'Changed'
    return {frame:({reducedMotion})=>owner.props.high && !reducedMotion}
  },
})
const view = mountRenderer(el,definition,{
  props:{name:'Ridge',id:1,high:true},
  onEvent(e) {
    if (e.type==='choose') e.value.toFixed()
    else e.value.toUpperCase()
  },
})
// @ts-expect-error the required properties are absent
mountRenderer(el,definition)
// @ts-expect-error invalid props on update
view.update({name:'Coast',id:'two',high:false})
createRenderers(new Map([['map',definition]]))
const globe = canvasRenderer({
  context:'webgl2', props:{night:'boolean'}, events:{place:'integer'},
  create({context,emit,props}) {
    context.clearColor(0,0,0,1)
    emit('place',1)
    return {frame:({pixelWidth,pixelHeight})=>{ if (props.night) context.viewport(0,0,pixelWidth,pixelHeight) }}
  },
})
mountRenderer(el,globe,{props:{night:false}})
const drawing = canvasRenderer({
  create({context}) { return {frame:()=>context.fillRect(1,2,3,4)} },
})
mountRenderer(el,drawing)

import { bindInteractions } from '../host/interactions.mjs'
const gestures = bindInteractions(el,{
  axis:'both', transform:true, fullscreen:true,
  onTransform(value) { value.rotation.toFixed() },
})
gestures.setPlaying(true)
gestures.dispose()
