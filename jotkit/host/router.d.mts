export type Route = {
  path:string
  name?:string
  children?:readonly Route[]
}
export type Match = {
  name:string
  params:Readonly<Record<string,string>>
}
export type PageMetadata = {
  title:string
  description?:string
  canonical?:string
  image?:string
  imageAlt?:string
  lang?:string
}
export type Destination = Match & {url:URL}
export type LoadedPage<Props> = {props:Props,meta:PageMetadata}
export function routeTable(routes:readonly Route[]):(pathname:string)=>Match|undefined
export function attachRouter<Props extends Record<string,unknown>>(
  root:HTMLElement,
  options:{
    routes:readonly Route[]
    app:{replaceProps(values:Props,revision?:number,pageURL?:string):unknown}
    load:(route:Destination & {signal:AbortSignal})=>LoadedPage<Props>|Promise<LoadedPage<Props>>
    onError?:(error:unknown,route:Destination & {kind:'push'|'replace'|'pop'})=>void
  }
):{
  navigate:(href:string|URL,options?:{replace?:boolean})=>Promise<boolean>
  dispose:()=>void
}
