import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, BookOpen, ChevronRight, Library } from 'lucide-react'
import { Card, CardBody } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { getReading, getReadings, type ReadingDoc } from '@/domain/learning'

/**
 * 丛书二级目录（2026-11-29）：
 * 大部头 EPUB 导入时按章节拆成多个子册，但书架只留一个整体入口。
 * 本页列出该丛书的所有子册，每册仍走原阅读器，阅读体验不变。
 */
export function SeriesDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [series, setSeries] = useState<ReadingDoc | null | undefined>(undefined)
  const [children, setChildren] = useState<ReadingDoc[]>([])

  useEffect(() => {
    let alive = true
    if (!id) return
    void (async () => {
      const container = await getReading(id)
      if (!alive) return
      setSeries(container && container.is_series ? container : null)
      if (!container?.series_children?.length) {
        setChildren([])
        return
      }
      const all = await getReadings()
      const byId = new Map(all.map((doc) => [doc.id, doc]))
      const ordered = container.series_children
        .map((childId) => byId.get(childId))
        .filter((doc): doc is ReadingDoc => Boolean(doc))
      if (alive) setChildren(ordered)
    })()
    return () => {
      alive = false
    }
  }, [id])

  if (series === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        正在打开丛书…
      </div>
    )
  }
  if (series === null) {
    return (
      <div className="min-h-screen bg-background p-4">
        <EmptyState icon={Library} title="丛书不存在" description="它可能已被移除。" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background pb-8">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-background/95 px-3 py-2 backdrop-blur">
        <button
          className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-muted"
          onClick={() => navigate(-1)}
          aria-label="返回"
          title="返回"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-semibold">{series.title}</div>
          <div className="text-[11px] text-muted-foreground">整套丛书 · {children.length} 册</div>
        </div>
      </header>

      {children.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={Library} title="还没有子册" description="导入时按章节拆分后会在这里列出。" />
        </div>
      ) : (
        <div className="space-y-2 p-3">
          {children.map((child, i) => (
            <Card
              key={child.id}
              className="cursor-pointer"
              onClick={() => navigate(`/reader/${child.id}`)}
            >
              <CardBody className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
                  <BookOpen className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">
                    {child.series_index ?? i + 1}. {child.title}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {child.word_count.toLocaleString('zh-CN')} 词
                    {(child.last_page ?? 0) > 0 ? ` · 读到第 ${child.last_page} 页` : ''}
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      <div className="px-4 pt-2 text-center">
        <Button variant="outline" size="sm" onClick={() => navigate('/')}>
          返回书架
        </Button>
      </div>
    </div>
  )
}
