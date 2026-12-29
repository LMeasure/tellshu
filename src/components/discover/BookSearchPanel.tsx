import { useEffect, useRef, useState } from 'react'
import { BookOpen, BookmarkPlus, Check, Loader2, Search as SearchIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { OfflineNotice } from '@/components/OfflineNotice'
import { useOnline } from '@/lib/offline'
import {
  DISCOVER_SOURCE_SITE,
  isShelfableBookId,
  searchBooks,
  BookSearchError,
  type BookHit,
} from '@/domain/discover/search'
import { isBookShelved, shelveDiscoveredBook } from '@/domain/learning'

/** 书名、作者和分类在本地查询。仅用户明确按情节搜索时调用检索接口。 */
type SearchProps = {
  catalog?: { value:string; open:()=>void; change:(text:string)=>void }
  initialPlot?: string
  actions?: React.ReactNode
  onCancel?: ()=>void
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; hits: BookHit[]; e2eMs: number }
  | { kind: 'empty' }
  | { kind: 'error'; message: string; retryable: boolean }

const BOOKS_HINT = '30 本公版英文原著'

/** 失败分类 → 用户可读文案（4xx 不重试的结论也如实说明） */
function errorMessage(error: BookSearchError): { message: string; retryable: boolean } {
  switch (error.kind) {
    case 'unavailable':
      return {
        message: '检索服务未启动，暂时无法按情节找书。',
        retryable: true,
      }
    case 'timeout':
      return { message: '检索超时，请稍后重试。', retryable: true }
    case 'bad_request':
      return { message: `检索请求被拒绝：${error.message}`, retryable: false }
    case 'server_error':
      return { message: '检索服务暂时不可用（已自动重试 3 次）。', retryable: true }
    case 'bad_response':
      return { message: '检索响应异常，请稍后重试或联系反馈。', retryable: true }
    default:
      return { message: error.message, retryable: true }
  }
}

export function BookSearchPanel({catalog, initialPlot='', actions, onCancel}: SearchProps = {}) {
  const [text, setText] = useState(initialPlot)
  const [submitted, setSubmitted] = useState(initialPlot.trim())
  /** 重试次数：点「重试」时自增，变化即重新触发检索（setSubmitted 同值不触发） */
  const [attempt, setAttempt] = useState(0)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  /** 本轮已入架的 book_id。按钮据此在「入架 / 已在书架」之间切换。 */
  const [shelved, setShelved] = useState<Set<string>>(() => new Set())
  const [toast, setToast] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const shelvePendingRef = useRef<Set<string>>(new Set())
  const offline = !useOnline()

  function showToast(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2600)
  }

  useEffect(() => {
    if (submitted === '') return
    const controller = new AbortController()
    abortRef.current?.abort() // 上一轮没结束也要顶掉
    abortRef.current = controller
    setPhase({ kind: 'loading' })

    searchBooks(submitted, { signal: controller.signal })
      .then((outcome) => {
        if (controller.signal.aborted) return
        setPhase(
          outcome.hits.length === 0
            ? { kind: 'empty' }
            : { kind: 'done', hits: outcome.hits, e2eMs: outcome.e2eMs },
        )
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof BookSearchError) {
          const { message, retryable } = errorMessage(error)
          setPhase({ kind: 'error', message, retryable })
        } else {
          setPhase({ kind: 'error', message: '检索失败，请稍后重试。', retryable: true })
        }
      })
    return () => controller.abort()
  }, [submitted, attempt])

  useEffect(() => {
    if (phase.kind !== 'done') return
    let alive = true
    const ids = [
      ...new Set(phase.hits.map((h) => h.bookId).filter((id) => isShelfableBookId(id))),
    ]
    void Promise.all(
      ids.map(async (bookId) => ((await isBookShelved(DISCOVER_SOURCE_SITE, bookId)) ? bookId : null)),
    )
      .then((flags) => {
        if (!alive) return
        setShelved((prev) => {
          const next = new Set(prev)
          for (const id of flags) if (id) next.add(id)
          return next
        })
      })
      .catch(() => {
        // 读书架失败不挡住检索结果；入架按钮仍可点，失败另有 toast。
      })
    return () => {
      alive = false
    }
  }, [phase])

  function submit() {
    if (text.trim() === '') return
    setSubmitted(text.trim())
  }

  async function onShelve(hit: BookHit) {
    // 不只拒绝 ''。非字符串、null/undefined、空串、纯空白都不进入入架。
    const bookId = hit.bookId
    if (!isShelfableBookId(bookId)) return
    if (shelved.has(bookId) || shelvePendingRef.current.has(bookId)) return
    shelvePendingRef.current.add(bookId)
    try {
      await shelveDiscoveredBook({
        title: hit.title,
        author: hit.author,
        source_site: DISCOVER_SOURCE_SITE,
        source_id: bookId,
      })
      setShelved((prev) => {
        const next = new Set(prev)
        next.add(bookId)
        return next
      })
      showToast('已加入书架，可在首页书架查看（正文待接入）')
    } catch {
      showToast('加入书架失败，请稍后重试')
    } finally {
      shelvePendingRef.current.delete(bookId)
    }
  }

  const loading = phase.kind === 'loading'
  const bar = <div className="shelf-heading" role="search" aria-label="找书">
    <label className="shelf-search">
      <SearchIcon size={18} aria-hidden/>
      <input type="search" maxLength={500} enterKeyHint="search"
        aria-label={catalog?'搜索书目':'按情节找书'}
        placeholder={catalog?'找书 · 书名、作者或书号':'描述情节，如为爱复仇的贵族青年'}
        value={catalog ? catalog.value : text}
        onFocus={catalog?.open}
        onChange={e=>catalog ? catalog.change(e.target.value) : setText(e.target.value)}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing || e.keyCode===229)return
          if(e.key==='Enter'){
            e.preventDefault()
            if(!catalog)submit()
            e.currentTarget.blur()
          }
          if(e.key==='Escape'&&!e.currentTarget.value){
            e.currentTarget.blur()
            onCancel?.()
          }
        }}/>
    </label>
    {!catalog && <button type="button" onClick={submit} disabled={!text.trim()||loading}>
      {loading && <Loader2 className="h-4 w-4 animate-spin"/>}搜索
    </button>}
    {actions}
  </div>
  if(catalog)return bar
  return (
    <div className="space-y-3">
      {bar}
      {offline && <OfflineNotice>按情节找书需要联网，书目和筛选仍可使用。</OfflineNotice>}

      {phase.kind === 'idle' ? (
        <EmptyState
          icon={BookOpen}
          title="描述情节，找一本想读的书"
          description="输入中文或英文情节，在 30 本公版英文原著中查找。"
        />
      ) : phase.kind === 'loading' ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在检索{BOOKS_HINT}…
        </div>
      ) : phase.kind === 'empty' ? (
        <EmptyState
          icon={BookOpen}
          title="没有找到相关的书"
          description="换个说法试试：多描述情节、人物或场景，少用抽象主题词。"
        />
      ) : phase.kind === 'error' ? (
        <ErrorState
          message={phase.message}
          onRetry={phase.retryable ? () => setAttempt((n) => n + 1) : undefined}
        />
      ) : (
        <>
          <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
            <span>命中 {phase.hits.length} 个片段</span>
            <span>本次检索 {phase.e2eMs.toFixed(0)} ms</span>
          </div>
          <div className="space-y-2">
            {phase.hits.map((h, i) => {
              const shelfable = isShelfableBookId(h.bookId)
              const onShelf = shelfable && shelved.has(h.bookId)
              const shelveLabel = onShelf ? '已在书架' : '入架'
              return (
                <div
                  key={`${h.bookId}-${h.chunkId}-${h.chunkIndex}-${i}`}
                  className="w-full rounded-lg border border-border/60 bg-card p-3 text-left shadow-soft"
                >
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-semibold">{h.title}</span>
                    <span className="ml-auto shrink-0">
                      <Badge>相似度 {h.score.toFixed(2)}</Badge>
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {h.author}
                    {h.chapterTitle !== null && h.chapterTitle !== '' && ` · ${h.chapterTitle}`}
                  </div>
                  <p className="mt-1 line-clamp-3 text-sm leading-relaxed text-foreground/90">
                    {h.content}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2 h-9 px-3 text-xs"
                    disabled={onShelf || !shelfable}
                    aria-label={onShelf ? `《${h.title}》已在书架` : `将《${h.title}》入架`}
                    title={shelveLabel}
                    onClick={() => void onShelve(h)}
                  >
                    {onShelf ? <Check className="h-4 w-4" /> : <BookmarkPlus className="h-4 w-4" />}
                    {shelveLabel}
                  </Button>
                </div>
              )
            })}
          </div>
        </>
      )}

      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-6">
          <div className="rounded-full bg-foreground/90 px-4 py-2 text-xs text-background shadow-soft">
            {toast}
          </div>
        </div>
      )}
    </div>
  )
}
