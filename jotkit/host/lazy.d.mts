export type StartWhen = 'visible' | 'interaction' | 'now'
export type ScreenHost = {
  dispose():void
  resize():void
  readonly value:unknown
  request(message:unknown, remember?:boolean):unknown
  replaceProps(values:Record<string,unknown>, revision?:number):unknown
}
export type Sender = ((input:unknown)=>unknown) & {close?():void}
export type ScreenLoader<T extends {dispose():void}, S extends {close?():void} & ((...args:never[])=>unknown)> =
  (context:{signal:AbortSignal})=>Promise<{
    send:S
    hydrate:(root:HTMLElement,send:S,options:Record<string,unknown>)=>T
  }>
export function wasmScreen(url:string|URL):ScreenLoader<ScreenHost,Sender>
export function hydrateWhen<T extends {dispose():void},S extends {close?():void} & ((...args:never[])=>unknown)>(
  root:HTMLElement,
  load:ScreenLoader<T,S>,
  config?:{
    when?:StartWhen
    rootMargin?:string
    signal?:AbortSignal
    options?:Record<string,unknown>
    onError?:(cause:unknown)=>void
  }
):{
  readonly state:'idle'|'loading'|'ready'|'failed'|'disposed'
  readonly error:unknown
  readonly app:T|undefined
  start():Promise<T>
  dispose():void
}
