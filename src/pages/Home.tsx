import { SyncIndicator } from '@/components/sync/SyncIndicator'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Flame, Play, Sparkles, BookMarked, RefreshCw } from 'lucide-react'
import { Card, CardBody } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Bookshelf } from '@/components/home/Bookshelf'
import { FireworkBurst } from '@/components/fx/FireworkBurst'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { Orchard } from '@/components/home/Orchard'
import { getLayerCounts, type LayerCounts } from '@/domain/learning'

/**
 * 首页 / 今日学习：学习入口 + 生词本/错题/掌握统计 + 书架。
 * 2026-10-07 改版（需求 2/3/7）：学习路径整体移到复习页；书架换 Bookshelf
 * 组件（导入入口 + 长按多选管理）；页面只保留一套搜索入口（顶部搜索栏）。
 * 2026-10-21：学习页「完成」跳回本页时带 location.state.firework，
 * 此时放一轮烟花庆祝（放完自动卸载；刷新本页 state 消失，不会重放）。
 */
export function Home() {
  const navigate = useNavigate()
  const desktop = useIsDesktop()
  const location = useLocation()
  const [counts, setCounts] = useState<LayerCounts | null>(null)
  /** 烟花庆祝（由学习页「完成」跳转触发） */
  const [celebrate, setCelebrate] = useState(false)

  useEffect(() => {
    getLayerCounts()
      .then(setCounts)
      .catch((err) => {
        console.error('[Home] 读取统计失败', err)
        setCounts({ new: 0, apply: 0, mastered: 0, wrong: 0, due: 0, total: 0 })
      })
  }, [])

  useEffect(() => {
    const st = location.state as { firework?: boolean } | null
    if (st?.firework) setCelebrate(true)
  }, [location.state])

  const c = counts ?? { new: 0, apply: 0, mastered: 0, wrong: 0, due: 0, total: 0 }

  return (
    <div className={desktop ? "desk-home" : "shelf-home"}>
      {desktop ? <Orchard counts={counts}/> : <aside className="study-summary">
      <Card>
        <CardBody>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-lg font-semibold">
              <Flame className="h-5 w-5 text-accent" /> 今日学习
            </div>
            <Badge>待复习 {c.due}</Badge>
            <div className="shelf-sync"><SyncIndicator inline/></div>
          </div>
          <Progress value={c.total ? Math.round((c.mastered / c.total) * 100) : 0} className="mb-4" />
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => navigate('/learn?book=CET4')}>
              <Play className="h-4 w-4" /> 学单词
            </Button>
            <Button variant="secondary" className="flex-1" onClick={() => navigate('/review')}>
              <RefreshCw className="h-4 w-4" /> 去复习
            </Button>
          </div>
        </CardBody>
      </Card>

      {/* 分层统计 */}
      <div className="study-counts grid grid-cols-3 gap-2">
        <Mini icon={BookMarked} label="生词本" value={c.new} onClick={() => navigate('/collection/new')} />
        <Mini icon={RefreshCw} label="错题" value={c.wrong} onClick={() => navigate('/collection/wrong')} />
        <Mini icon={Sparkles} label="已掌握" value={c.mastered} onClick={() => navigate('/collection/mastered')} />
      </div>

      {/* 书架（导入入口 + 长按多选管理，见 Bookshelf） */}
      </aside>}
      <Bookshelf desktop={desktop}/>

      {/* 学习完成庆祝：烟花放完自动卸载（prefers-reduced-motion 时 CSS 直接隐藏） */}
      {celebrate && <FireworkBurst onDone={() => setCelebrate(false)} />}
    </div>
  )
}

function Mini({
  icon: Icon,
  label,
  value,
  onClick,
}: {
  icon: typeof BookMarked
  label: string
  value: number
  onClick: () => void
}) {
  return (
    <button onClick={onClick} className="rounded-lg bg-card p-3 text-center shadow-soft">
      <Icon className="mx-auto h-5 w-5 text-accent" />
      <div className="mt-1 text-xl font-bold">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </button>
  )
}
