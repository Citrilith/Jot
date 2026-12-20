import { attachRouter, routeTable } from '../host/router.mjs'

const routes = [{path:'/guides',name:'index',children:[{path:':slug',name:'guide'}]}] as const
const get = routeTable(routes)
get('/guides/clouds')?.params.slug?.toUpperCase()
declare const root:HTMLElement
const router = attachRouter(root,{
  routes,
  app:{replaceProps(values:{title:string}) {return {ok:!!values.title}}},
  async load({params,signal}) {
    signal.throwIfAborted()
    return {meta:{title:'Guide'},props:{title:params.slug || 'All guides'}}
  },
})
router.navigate('/guides',{replace:true}).then(ok=>ok.valueOf())
// @ts-expect-error browser destinations require a string or URL
router.navigate(42)
router.dispose()
