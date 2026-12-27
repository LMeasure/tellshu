// Build pinned, self-contained illustrated editions from the archived GITenberg HTML and images.
const fs=require('node:fs'), assert=require('node:assert/strict'), {JSDOM}=require('jsdom')
const {createHash}=require('node:crypto')
const sha=b=>createHash('sha256').update(b).digest('hex')
const dir='data/book-audit/', out='public/classics/original/'
fs.mkdirSync(out,{recursive:true})
const files=prefix=>fs.readdirSync(dir).filter(p=>p.startsWith(prefix+'-')&&p.endsWith('.json')).sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).map(p=>JSON.parse(fs.readFileSync(dir+p)))
const sources=require('../scripts/classics/sources.json')
const manifest={}
for(const [id,n] of [[201,12],[135,41]]){
 const raw=files('original'+id).join('')
 const images=Object.assign({},...files('img'+id))
 assert.equal(Object.keys(images).length,n)
 assert(/<\/html>\s*$/i.test(raw))
 const {window}=new JSDOM(raw)
 const doc=window.document
 assert.equal(doc.images.length,n)
 const original=doc.body.textContent
 assert(!/[\uFFFD\x00-\x08\x0e-\x1f\x80-\x9f]|Ã.|Â |â€/.test(original))
 const allowed=new Set('html head meta title style body pre br h1 h2 h3 h4 p img span table tbody tr td a div sup hr big b i'.split(' '))
 for(const el of doc.querySelectorAll('*')){
   assert(allowed.has(el.localName),el.localName)
   for(const a of [...el.attributes])if(!/^(?:id|name|class|style|width|height|align|valign|border|cellpadding|cellspacing|colspan|rowspan|lang|title|alt|href|src|type)$/i.test(a.name))el.removeAttribute(a.name)
 }
 doc.querySelectorAll('meta').forEach(m=>m.remove())
 const records=[]
 for(const img of doc.images){
   const name=img.getAttribute('src')
   const data=Buffer.from(images[name],'base64')
   const type=name.endsWith('.png')?'png':'jpeg'
   assert(type==='png'?data.toString('ascii',1,4)==='PNG':data.readUInt16BE()===0xffd8)
   img.src='data:image/'+type+';base64,'+data.toString('base64')
   img.setAttribute('data-source',name)
   img.alt=img.alt.trim() || name
   const link=img.closest('a')
   if(link)link.removeAttribute('href')
   records.push({name,sha256:sha(data)})
 }
 for(const a of doc.querySelectorAll('a[href]')){
   if(!a.getAttribute('href').startsWith('#'))a.removeAttribute('href')
 }
 doc.head.insertAdjacentHTML('afterbegin',`<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'">`)
 const style=doc.createElement('style')
 style.textContent='img{max-width:100%;height:auto}pre{max-width:100%;overflow:auto}body{overflow-wrap:anywhere}table{max-width:100%}@media(min-width:701px){html body{width:min(90%,40rem);margin-inline:auto}}@media(max-width:700px){body{margin:4%}table{width:100%!important}div.figleft,div.figright,div.figure,div.figcenter{max-width:100%;margin-inline:auto}}'
 doc.head.appendChild(style)
 assert.equal(original,doc.body.textContent)
 // HTML parsing consumes one leading line feed after a pre start tag.
 const html='<!doctype html>\n'+doc.documentElement.outerHTML.replace(/(<pre\b[^>]*>)\n/gi,'$1\n\n')
 fs.writeFileSync(out+id+'.html',html)
 manifest[id]={repo:sources[id].repo,path:id+'-h/'+id+'-h.htm',source:sha(raw),text:sha(original),file:sha(html),images:records}
 window.close()
}
fs.writeFileSync('scripts/classics/illustrations.json',JSON.stringify(manifest,null,2)+'\n')
