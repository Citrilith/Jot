// build.py supplies the exact public files and their content hashes.
const assets = __ASSETS__
const prefix = 'fieldday:static-shell:v1:'
const cacheName = prefix + '__VERSION__'

self.addEventListener('install', event => {
  // Install one coherent build. A partial update fails before activation.
  const requests = Object.entries(assets).map(([path,integrity]) =>
    new Request(new URL(path,self.location.origin), {
      credentials:'omit', redirect:'error', cache:'reload', integrity,
    }))
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(requests)))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const {request} = event
  if (request.method !== 'GET' || request.headers.has('authorization') || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search || !Object.hasOwn(assets,url.pathname)) return
  // Runtime requests never populate the cache, even on a miss.
  event.respondWith(caches.open(cacheName).then(cache => cache.match(request))
    .then(hit => hit ?? fetch(request)))
})
