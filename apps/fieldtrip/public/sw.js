const CACHE = "fieldtrip-shell-v3"
const ROOT = new URL(self.registration.scope).origin

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    const root = new URL("./", self.registration.scope)
    await cache.add(root.href)
    const manifestResponse = await fetch(new URL("asset-manifest.json", root))
    if (!manifestResponse.ok) throw new Error("App asset manifest unavailable")
    const manifest = await manifestResponse.json()
    const paths = Object.values(manifest).flatMap((entry) => [entry.file, ...(entry.css || []), ...(entry.assets || [])]).filter((path) => typeof path === "string")
    await cache.addAll([...new Set(paths)].map((path) => new URL(path, root).href))
    await self.skipWaiting()
  })())
})

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("fieldtrip-shell-") && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()))
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== "GET" || url.origin !== ROOT || request.headers.has("range")) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    if (request.mode === "navigate") {
      const cached = (await cache.match(request, { ignoreVary: true })) || (await cache.match(new URL("./", self.registration.scope).href, { ignoreVary: true }))
      if (cached) return cached
      try {
        const response = await fetch(request)
        if (response.ok) await cache.put(request, response.clone())
        return response
      } catch {
        return Response.error()
      }
    }
    const cached = await cache.match(request, { ignoreVary: true })
    if (cached) return cached
    try {
      const response = await fetch(request)
      if (response.ok && response.type === "basic") await cache.put(request, response.clone())
      return response
    } catch {
      return Response.error()
    }
  })())
})
