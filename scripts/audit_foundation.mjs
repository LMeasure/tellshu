import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const [before,after]=process.argv.slice(2)
const read=(dir,k)=>JSON.parse(readFileSync(dir+'/foundation/'+k+'.json','utf8'))
const counts={}
const l1 = new Set(JSON.parse(readFileSync(before+'/bank/L1.json','utf8')).map(([w])=>w.toLowerCase().replaceAll('’',"'")))
function inc(k){counts[k]=(counts[k]??0)+1}
function metrics(row){
  const cn=/[一-龥]/.test(row.definition_zh??'')
  const ipa=!!row.ipa?.trim()
  const pair=row.examples?.some(e=>e.en?.trim()&&/[一-龥]/.test(e.zh))??false
  return {cn,ipa,pair,all:cn&&ipa&&pair}
}
const sample=[]
for(let n=0;n<4096;n++){
 const k=n.toString(16).padStart(3,'0')
 const a=read(before,k), b=read(after,k)
 assert.equal(Object.keys(a).length,Object.keys(b).length)
 for(const [w,r] of Object.entries(a)){
  const s=b[w]
  assert.equal(r.id,s.id,w)
  const x=metrics(r), y=metrics(s)
  for(const key in x){
    if(x[key])assert(y[key],w+key)
    if(x[key])inc('before '+key)
    if(y[key])inc('after '+key)
    if(l1.has(w)){
      if(x[key])inc('L1 before '+key)
      if(y[key])inc('L1 after '+key)
    }
  }
  if(l1.has(w))inc('L1')
  if(s.derived_from&&r.frequency_rank<5000)sample.push([r.frequency_rank,w,s.definition_zh,s.ipa])
  if(s.ipa_source==='规则推导')inc('derived IPA')
  for(const field of ['definition_zh','ipa','definition_en'])if(r[field])assert.equal(s[field],r[field],w)
  if(!x.pair&&y.pair){
   const e=s.examples.find(e=>e.zh)
   for (const [i,old] of (r.examples??[]).entries()) assert.equal(s.examples[i].en,old.en,w)
   assert(e.source,w)
   if(['what?','yes!','a.m.','p.m.','24/7','911'].includes(w))assert(e.en.toLowerCase().includes(w))
   else if(!e.en.toLowerCase().replaceAll('’',"'").match(/[a-z]+(?:['-][a-z]+)*/g)?.includes(w))inc('token mismatch')
  }
 }
}
assert.equal(counts.L1,l1.size)
assert(!counts['token mismatch'])
console.log(counts)
console.log(sample.sort((a,b)=>a[0]-b[0]).slice(0,6))
