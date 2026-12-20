// Generated paths contain structural indices only. Never echo the expected or
// actual values, markup, field input, application keys or host file paths.
export class HydrationMismatch extends Error {
  constructor(where) {
    super('Jot hydration mismatch at '+where+'.')
    this.name='HydrationMismatch'
    this.code='hydration-mismatch'
    const [path,...reason]=where.split(' ')
    this.path=path
    this.reason=reason.join(' ') || 'element'
  }

  locate(map) {
    if (map?.version!==1 || !map.nodes) return
    let path=this.path
    while (path) {
      const point=Object.hasOwn(map.nodes,path) && map.nodes[path]
      if (point && typeof point.file==='string' && /^[A-Za-z0-9_ .-]{1,128}\.jot$/.test(point.file) &&
          [point.line,point.column].every(n=>Number.isSafeInteger(n) && n>0)) {
        const {file,line,column}=point
        this.location={file,line,column}
        this.message+=' ('+file+':'+line+':'+column+')'
        return
      }
      const end=path.lastIndexOf('/')
      if (end===-1) break
      path=path.slice(0,end)
    }
  }
}
