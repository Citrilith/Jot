export type Gesture = {
  source:'drag'|'transform'|'keyboard'|'wheel'
  dx:number
  dy:number
  scale:number
  rotation:number
  x:number
  y:number
  width:number
  height:number
  pointers:number
}
export type InteractionOptions = {
  axis?:'vertical'|'horizontal'|'both'
  transform?:boolean
  keyboardStep?:number
  resumeDelay?:number
  playing?:boolean
  label?:string
  signal?:AbortSignal
  wheel?:boolean
  fullscreen?:true|HTMLElement
  dragFrom?(control:Element):boolean
  onTransform?(delta:Gesture):void
  onSwipe?(direction:'left'|'right'|'up'|'down'):void
  onReset?():void
  onHover?(hovering:boolean):void
  onDrag?(dragging:boolean):void
  onPlaying?(enabled:boolean):void
  onRunning?(enabled:boolean):void
  onFullscreen?(active:boolean):void
  onFullscreenError?(error:unknown):void
}
export function bindInteractions(element:HTMLElement,options?:InteractionOptions): {
  readonly playing:boolean
  readonly running:boolean
  readonly dragging:boolean
  readonly fullscreen:boolean
  setPlaying(value:boolean):void
  toggleFullscreen():Promise<boolean>
  dispose():void
}
