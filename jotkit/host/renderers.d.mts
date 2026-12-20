export type Rule = 'string' | 'integer' | 'number' | 'boolean' | ((value: unknown) => boolean)
export type Schema = Readonly<Record<string, Rule>>
type FromRule<R> = R extends 'string' ? string : R extends 'boolean' ? boolean :
  R extends 'number' | 'integer' ? number : R extends (v:unknown)=>v is infer T ? T : unknown
export type Values<S extends Schema> = { readonly [K in keyof S]: FromRule<S[K]> }
type Identity = { readonly element:HTMLElement, readonly part?:string, readonly key:string|number|null }
export interface Size { readonly width:number, readonly height:number, readonly dpr:number, readonly reducedMotion:boolean }
export interface Frame extends Size { readonly time:number, readonly delta:number }
export type Owner<P extends Schema,E extends Schema> = Identity & {
  readonly root:HTMLDivElement
  readonly signal:AbortSignal
  readonly props:Values<P>
  readonly visible:boolean
  emit<K extends keyof E & string>(name:K,value:Values<E>[K]):boolean
  invalidate():void
  ready(on:boolean):void
  fail(error:unknown):void
}
export interface Hooks<P extends Schema> {
  update?(props:Values<P>,previous:Values<P>):void
  resize?(size:Size):void
  visible?():void
  hidden?():void
  frame?(frame:Frame):boolean|void
  dispose?():void
}
export type Definition<P extends Schema,E extends Schema> = {
  props?:P
  events?:E
  eager?:boolean
  fallback?:string
  mount(owner:Owner<P,E>):Hooks<P>|void|Promise<Hooks<P>|void>
}
export type RendererEvent<P extends Schema,E extends Schema> = {
  [K in keyof E]: Identity & {readonly props:Values<P>,readonly type:K,readonly value:Values<E>[K]}
}[keyof E]
type Listener<P extends Schema,E extends Schema> = {
  onEvent?(event:RendererEvent<P,E>):void
  onError?(failure:Identity & {error:unknown}):void
}
export interface RendererHandle<P extends Schema> {
  readonly status:'waiting'|'loading'|'mounted'|'error'|'disposed'
  update(props:Values<P>):boolean
  invalidate():void
  retry():boolean
  dispose():void
}
export function defineRenderer<const P extends Schema = {},const E extends Schema = {}>(definition:Definition<P,E>):Definition<P,E>
export function mountRenderer<P extends Schema,E extends Schema>(
  element:HTMLElement, definition:Definition<P,E>,
  ...args: {} extends Values<P> ? [options?:Listener<P,E> & Partial<Identity> & {props?:Values<P>}] :
    [options:Listener<P,E> & Partial<Identity> & {props:Values<P>}]
):RendererHandle<P>
export function createRenderers<P extends Schema,E extends Schema>(
  registrations:Iterable<readonly [string,Definition<P,E>]>, options?:Listener<P,E>
): {retry(element:HTMLElement):boolean}
