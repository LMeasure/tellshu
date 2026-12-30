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
    // Older clients still use the original text endpoint.
    if (id === '23950') return env.ASSETS.fetch(new URL('/classics/23950.txt',url).href)
    const path = id+'/pg'+id+'.txt'
    const dir = (id.slice(0,-1).split('').join('/') || '0')+'/'+id+'/'+id
    const sources = [
      'https://mirror.cs.odu.edu/gutenberg-epub/'+path,
      'https://gutenberg.pglaf.org/cache/epub/'+path,
      'https://mirrors.xmission.com/gutenberg/'+dir+'-0.txt',
      'https://mirror.csclub.uwaterloo.ca/gutenberg/'+dir+'.txt'
    ]
    const status = []
    for (const source of sources) {
      const controller = new AbortController()
      const timeout = setTimeout(()=>controller.abort(),6800)
      try {
        const response = await fetch(source,{
          signal:controller.signal, redirect:'follow',
          headers:{'Accept':'text/plain','User-Agent':'Tellshu-Reader/1.0 (+https://tallshu.com/)'},
          cf:{cacheEverything:true,cacheTtlByStatus:{'200-299':604800,'400-599':0}}
        })
        status.push(response.status)
        if (response.ok && !/html|json/i.test(response.headers.get('content-type')||'')) {
          return new Response(response.body,{headers:{
            'Content-Type':'text/plain; charset=utf-8',
            'Cache-Control':'public, max-age=86400',
            'X-Library-Source':new URL(source).hostname,
            'X-Content-Type-Options':'nosniff'
          }})
        }
        await response.body?.cancel()
      } catch {status.push(0)}
      finally {clearTimeout(timeout)}
    }
    return new Response(null,{status:502,headers:{'X-Library-Status':status.join(','),'Cache-Control':'no-store'}})
  }
}
