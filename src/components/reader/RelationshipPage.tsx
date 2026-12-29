import type { ReadingDoc } from '@/domain/types'
import { isMapTitle } from '@/lib/relationshipTitle'

type Person = [name:string, original:string]
type Tie = [label:string, name:string, original:string]
type Cast = [Person,Tie,Tie,Tie,Tie]

// 仅按已核对的书号展示。四周的关系均从中心人物出发。
const cast: Record<string,Cast> = {
  '201': [
    ['正方形','A Square'], ['引路人','球体','The Sphere'], ['妻子','直线','A Straight Line'],
    ['兄弟','另一位正方形','My Brother'], ['孙子','六边形','The Hexagons'],
  ],
  '135': [
    ['珂赛特','Cosette'], ['母亲','芳汀','Fantine'], ['养父','冉阿让','Jean Valjean'],
    ['寄养人','德纳第夫妇','The Thenardiers'], ['恋人','马吕斯','Marius'],
  ],
  '45': [
    ['安妮','Anne Shirley'], ['收养人','玛丽拉','Marilla'], ['收养人','马修','Matthew'],
    ['挚友','戴安娜','Diana'], ['同学','吉尔伯特','Gilbert'],
  ],
  '113': [
    ['玛丽','Mary Lennox'], ['姨父','克雷文先生','Archibald Craven'], ['表亲','科林','Colin'],
    ['朋友','迪肯','Dickon'], ['女仆','玛莎','Martha'],
  ],
}

type RelationshipMap =
  | {kind:'guide'; people:Cast}
  | {kind:'source'; title:string; image?:string; lines:string[]}

export function relationshipMap(doc: ReadingDoc | null | undefined, paragraphs: string[]): RelationshipMap | null {
  if(doc?.type!=='book')return null
  const chapters=doc.chapters ?? []
  const fromImage=chapters.find(c=>c.relationshipImage)
  if(fromImage && /^data:image\/(png|jpeg|webp|gif);base64,/.test(fromImage.relationshipImage!)){
    return {kind:'source',title:isMapTitle(fromImage.title)?fromImage.title:'人物关系图',image:fromImage.relationshipImage,lines:[]}
  }
  const chapter=chapters.find(c=>isMapTitle(c.title))
  const start=chapter?.para ?? paragraphs.findIndex(isMapTitle)
  if(start>=0){
    const end=chapters.find(c=>c.para>start)?.para
    const first=start+(isMapTitle(paragraphs[start]??'')?1:0)
    const lines:string[]=[]
    for(let i=first;i<(end??paragraphs.length);i++){
      const line=paragraphs[i]
      if(!line || (!end && /^(?:第.{1,10}[章回卷节]|(?:chapter|part|section)\s+\w+|序章|前言|序言|正文|目录)/i.test(line)))break
      if(end===undefined && line.length>180)break
      lines.push(line)
    }
    if(lines.length && (chapter || lines.some(l=>/[─│└├→←—:：↔父母子女兄妹]|\s-\s/.test(l)))){
      return {kind:'source',title:chapter?.title??paragraphs[start],lines}
    }
  }
  const key=doc.source_id
  return doc.source_site==='gutenberg' && key && Object.prototype.hasOwnProperty.call(cast,key) ? {kind:'guide',people:cast[key]} : null
}

export function RelationshipPage({map}: {map:RelationshipMap}){
  return <section className="relationship-page reader-nobar" role="region" aria-label="人物关系图" tabIndex={0}>
    <h2>{map.kind==='source'?map.title:'人物关系图'}</h2>
    {map.kind==='guide' ? <>
      <div className="cast-chart">
        <div className="cast-person cast-center"><strong>{map.people[0][0]}</strong><span>{map.people[0][1]}</span></div>
        {map.people.slice(1).map(([tie,name,original],i)=>
          <div key={i} className={'cast-tie cast-'+['north','west','east','south'][i]}>
            <span className="cast-edge">{tie}</span>
            <div className="cast-person"><strong>{name}</strong><span lang="en">{original}</span></div>
          </div>)}
      </div>
      <p className="reader-muted">述树整理</p>
    </>:map.image?<img src={map.image} alt={map.title}/>:<pre>{map.lines.join('\n')}</pre>}
  </section>
}
