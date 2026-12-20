import type { Schema, Size, Frame, Hooks, Owner, Definition } from './renderers.mjs'
type Context = 'external' | 'webgl2' | '2d'
type Device<C> = C extends 'external' ? null : C extends 'webgl2' ? WebGL2RenderingContext : CanvasRenderingContext2D
export type CanvasSize = Size & { readonly pixelWidth:number, readonly pixelHeight:number }
export type CanvasFrame = Frame & CanvasSize
type CanvasHooks<P extends Schema> = Omit<Hooks<P>,'frame'|'resize'> & {
  frame(info:CanvasFrame):boolean|void
  resize?(size:CanvasSize):void
}
export function canvasRenderer<const P extends Schema = {},const E extends Schema = {},C extends Context = '2d'>(options:{
  context?:C
  attributes?:C extends 'webgl2' ? WebGLContextAttributes : C extends '2d' ? CanvasRenderingContext2DSettings : never
  label?:string
  fallback?:string
  props?:P
  events?:E
  maxDpr?:number
  maxPixels?:number
  create(owner:Omit<Owner<P,E>,'ready'|'fail'> & {
    readonly canvas:HTMLCanvasElement
    readonly context:Device<C>
  }):CanvasHooks<P>|Promise<CanvasHooks<P>>
}):Definition<P,E>
