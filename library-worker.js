import ids from './library-ids.json'
const allowed = new Set(ids)
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/library/text/')) return env.ASSETS.fetch(request)
    const match = /^\/library\/text\/([1-9]\d{0,5})$/.exec(url.pathname)
    if (!match || !allowed.has(Number(match[1]))) return new Response(null,{status:404})
    if (request.method !== 'GET') return new Response(null,{status:405})
    const id = match[1]
    try {
      const response = await fetch('https://gutenberg.pglaf.org/cache/epub/'+id+'/pg'+id+'.txt',{
        redirect:'error', cf:{cacheEverything:true,cacheTtlByStatus:{'200-299':604800,'400-599':0}}
      })
      if (response.ok && response.headers.get('content-type')?.startsWith('text/plain')) {
        return new Response(response.body,{headers:{
          'Content-Type':'text/plain; charset=utf-8',
          'Cache-Control':'public, max-age=86400',
          'X-Content-Type-Options':'nosniff'
        }})
      }
    } catch {}
    return new Response(null,{status:502})
  }
}
