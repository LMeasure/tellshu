// node scripts/prepare_lexicons.mjs RAW_DIR NEW_DIR
// RAW_DIR contains ecdict.csv, en_US.txt, en_UK.txt and the four license notices.
// ECDICT 0e527e22e0e0d22f012b0ed251a8dddd5891773b
// en_US f7cdfe30714777ad3f928977586e7425881687b4, en_UK f33a9d08cba10e434e20b0a6d417857e11680030
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
function translations(s) {
let out=[]
for(let line of s.split('\n')){
let m=line.match(/^([a-z][a-z'-]{1,39}),(?:"(?:[^"]|"")*"|[^,"]*),(?:"(?:[^"]|"")*"|[^,"]*),("(?:[^"]|"")*"|[^,"]*),/)
if(!m)continue
let zh=m[2].replace(/^"|"$/g,'').replaceAll('""','"').split('\\n').map(x=>x.trim()).filter(x=>/[一-龥]/.test(x)&&!/(网络|人名|地名|姓氏|音译|[\t<>]|http|[?？]{2})/.test(x)).join('；')
if(zh&&zh.length<=350)out.push(m[1]+'\t'+zh)
}

return out
}
const [raw,dest] = process.argv.slice(2)
const read = name => readFileSync(join(raw,name),'utf8').replaceAll('\r\n','\n').trimEnd()
const rows = translations(read('ecdict.csv'))
assert.equal(rows.length,318597)
mkdirSync(dest)
writeFileSync(join(dest,'ec-full.tsv'),rows.join('\n')+'\n')
for (const lang of ['us','uk']) {
  const data=read('en_'+lang.toUpperCase()+'.txt')
  assert.equal(data.split('\n').length,lang==='us'?125927:65119)
  writeFileSync(join(dest,lang+'.tsv'),data+'\n')
}
for(const prefix of ['uk','ipa','cmu','ecdict']){
  const name=prefix+'-license.txt'
  copyFileSync(join(raw,name),join(dest,name))
}
