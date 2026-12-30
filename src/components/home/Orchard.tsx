import { useNavigate } from 'react-router-dom'
import { ArrowRight, BookMarked, CircleCheckBig, RefreshCw, BookOpen, Sprout, NotebookPen } from 'lucide-react'
import type { LayerCounts } from '@/domain/learning'

export function Orchard({counts:c}:{counts:LayerCounts|null}) {
  const navigate=useNavigate()
  const ratio=c?.total ? Math.min(100,Math.round(100*c.mastered/c.total)) : 0
  const items=[
    {label:'生词本',slug:'new',value:c?.new,Icon:BookMarked},
    {label:'错题',slug:'wrong',value:c?.wrong,Icon:NotebookPen},
    {label:'已掌握',slug:'mastered',value:c?.mastered,Icon:CircleCheckBig},
  ]
  return <>
    <section className="orchard" aria-label="今日学习">
      <div className="orchard-copy">
        <h1>今日学习</h1>
        <p>{!c?'正在读取学习进度…':c.due ? <>今天有 <b>{c.due}</b> 个单词等你复习</>: c.total?'今天的复习已完成，继续学点新词吧。':'从一个新单词，开始今天的学习。'}</p>
        <div className="orchard-buttons">
          <button onClick={()=>navigate('/learn?book=CET4')}><BookOpen size={18}/>学单词</button>
          <button onClick={()=>navigate('/review')}><RefreshCw size={16}/>去复习</button>
        </div>
      </div>
    </section>
    <section className="desk-vocab" aria-label="词汇进度">
      <h2><Sprout size={22}/>词汇进度</h2>
      <div className="mastery"><span>已掌握 {c?.mastered??'–'} / {c?.total??'–'} 词</span><b>{c?ratio+'%':'–'}</b></div>
      <div className="growth-track" role="progressbar" aria-label="词汇掌握比例" aria-valuenow={ratio}>
        <div style={{width:ratio+'%'}}><span className="little-apple"/></div>
      </div>
      {items.map(({label,slug,value,Icon})=><button key={slug} onClick={()=>navigate('/collection/'+slug)}>
        <Icon size={18}/><span>{label}</span><strong>{value??'–'}</strong><ArrowRight size={16}/>
      </button>)}
    </section>
  </>
}
