import flatlandTitle from '@/data/flatlandFrontispiece.json'
import { relationshipMap, RelationshipPage } from '@/components/reader/RelationshipPage'
import { ReaderBookTitle } from '@/components/reader/ReaderBookTitle'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  Network,
  BookOpenText,
  Volume2,
  Copy,
  Headphones,
  Square,
  BookOpen,
  ArrowLeft,
  Mic,
  LoaderCircle,
  Play,
  Pause,
  Trash2,
  Eye,
  EyeOff,
  Languages,
  Search,
  Lock,
  KeyRound,
  Pencil,
} from 'lucide-react'
import { IconReset, IconBroom } from '@/components/icons/shushu'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog } from '@/components/ui/dialog'
import { InlineDictation } from '@/components/learning/InlineDictation'
import { PageFlipContainer, type PageFlipHandle } from '@/components/reader/PageFlipContainer'
import { ReaderControlCenter, type PanelTab } from '@/components/reader/ReaderControlCenter'
import { NoteDetail } from '@/components/reader/NotesSheet'
import { SelectionPopup, FEEDBACK_MAILTO } from '@/components/reader/SelectionPopup'
import { BookmarkRibbon } from '@/components/reader/BookmarkRibbon'
import { captureSelection, clearSelection, type CapturedSelection } from '@/components/reader/selectionCapture'
import { GESTURE_SHIELD_ATTR, swallowFollowingClick } from '@/lib/gestureShield'
import { annotationCss, splitByRanges } from '@/lib/annotate'
import { useMediaAudio } from '@/hooks/useMediaAudio'
import { cn } from '@/lib/utils'
import { speakFocused, cancelSpeech, isSpeechSupported, isWeChatBrowser } from '@/lib/speech'
import { audioBus, splitSentences } from '@/lib/audioBus'
import { ListenSession, type ListenUnit } from '@/lib/listenSession'
import {
  buildListenUnits,
  firstUnitIndexOfSentence,
  lastUnitIndexOfSentence,
} from '@/lib/listenPlan'
import { detectBilingual, detectLanguage, type LangKind } from '@/lib/textLang'
import { createRecorderSession, isRecordingSupported, fmtDuration, recitationTitle } from '@/lib/recorder'
import type { RecordingSession } from '@/services/recording'
import { paginate } from '@/lib/paging'
import { paginateSteps, pageContains, pageForPosition, paraToPageMap, wholeParaPages, type FitPage } from '@/lib/fitPaging'
import {
  DEFAULT_MASK_CONFIG,
  buildMaskPlan,
  collectSlots,
  dictationStats,
  inlineState,
  slotKey,
  tokenize,
  type MaskConfig,
} from '@/lib/masking'
import { lookupWordVariants } from '@/data/repository'
import { lemmaCandidates, stripWordPunct } from '@/lib/wordSense'
import { WordPopover } from '@/components/word/WordPopover'
import { lookupLocal } from '@/data/translationClient'
import { LOCAL_TRANSLATION_MISSING } from '@/domain/localTranslation'
import {
  updateReadingPage,
  addReadingTime,
  addDictationTime,
  getReading,
  isDiscoveredBook,
  saveDictationProgress,
  getRecitationsByDoc,
  addRecitation,
  deleteRecitation,
  addBookmark,
  removeBookmark,
  getAnnotationsByDoc,
  addAnnotation,
  updateAnnotation,
  deleteAnnotation,
  type Recitation,
  type ReadingAnnotation,
  type ReadingDoc,
} from '@/domain/learning'
import { searchPages } from '@/domain/pdf'
import { useAppStore, type ReaderPrefs } from '@/store/useAppStore'
import type { AnnotationColor, AnnotationStyle } from '@/domain/types'
import type { ContentWord } from '@/data/types'

/** 发现书已入架但正文仍空：不进入翻页 / 听书 / 默写，只展示待接入。 */
function isPendingDiscoveredBody(doc: ReadingDoc | null | undefined): boolean {
  return !!doc && isDiscoveredBook(doc) && doc.content.trim() === ''
}

/**
 * 阅读器 V3.0（2026-10-09 需求梳理）
 * ------------------------------------------------------------------
 * 【综合控制中心】底部弹窗 = 5 项导航（目录 / 笔记 / 进度 / 听书 / 设置）：
 *   单击正文 Toggle 呼出/隐藏；点面板外关闭；面板内部 stopPropagation 防误触。
 *   单击同时强制清除选区；长按才触发划词（时间/位移阈值隔离，见 PageFlipContainer）。
 * 【一页即一屏】按**真实渲染高度**分页（lib/fitPaging），页面层固定高度、不滚动，
 *   只左右滑动；超长段落按行拆成片段跨页，坐标仍以「整段」为准（selectionCapture）。
 * 【翻页方式】平滑（三页连排跟手）/ 覆盖（整页盖上，不透明底 + z-index 分层，修重叠 Bug）/
 *   仿书本 / 上下滚动。
 * 【笔记】虚线（dashed）标识；点虚线文字弹「笔记详情」（可编辑/删除，标注来源）。
 * 【进度】极简 UI：— ◯ —，可输入页码跳转、拖动圆点快速翻页。
 * 【听书】独立 Tab：播放/暂停、语速、刻度定时关闭、本集结束后关闭。
 */
type Mode = 'read' | 'memo'
const LANG_LABEL: Record<LangKind, string> = {
  zh: '中文',
  en: '英文',
  mixed: '中英混排',
}

function unitLabel(lang: LangKind, n: number): string {
  return `${n} ${lang === 'zh' ? '字' : lang === 'en' ? '词' : '字词'}`
}

const FONT_STACKS: Record<ReaderPrefs['fontFamily'], string> = {
  kai: '"Kaiti SC", KaiTi, STKaiti, "Noto Serif SC", serif',
  sans: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: '"Songti SC", SimSun, "Noto Serif SC", Georgia, serif',
}

/** 窄屏按边距排版，宽屏再限制每行字数。测量和展示共用同一组尺寸。 */
const MARGIN_PX: Record<ReaderPrefs['margin'], number> = { sm: 16, md: 24, lg: 32 }
const COLUMN_EM: Record<ReaderPrefs['margin'], number> = { sm: 41, md: 36, lg: 31 }
/** 底部导航栏高度（h-14 = 56px）：分页预算预留，严防导航栏弹出时遮挡末行文字 */
const NAV_RESERVE = 56
/** 首行缩进宽度（与 tailwind indent-8 = 2rem 一致） */
const INDENT_PX = 32

function IconAction({
  label,
  onClick,
  active = false,
  secondary = false,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  secondary?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'flex h-9 w-9 items-center justify-center rounded-lg transition-colors touch-target',
        secondary && 'reader-audio-extra',
        active ? 'bg-accent text-accent-foreground' : 'bg-secondary text-secondary-foreground hover:bg-muted',
      )}
    >
      {children}
    </button>
  )
}

function MemoTimer({
  running,
  seconds,
  onToggle,
}: {
  running: boolean
  seconds: number
  onToggle: () => void
}) {
  return (
    <button
      onClick={onToggle}
      aria-label={running ? '暂停计时' : '开始计时'}
      className={cn(
        'flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors touch-target',
        running ? 'bg-accent text-accent-foreground' : 'bg-primary text-primary-foreground',
      )}
    >
      {running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      <span className="font-mono text-base tabular-nums">{fmtDuration(seconds * 1000)}</span>
    </button>
  )
}

type TextChunk = Pick<FitPage, 'frags'>
const TextBlock = memo(function TextBlock({ chunk, active, render }: {
  chunk: TextChunk
  active: string
  render: (frag: TextChunk['frags'][number], active: string) => React.ReactNode
}) {
  return <>{chunk.frags.map(f => render(f, active))}</>
})

export function Reader() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const flipRef = useRef<PageFlipHandle>(null)

  const speechRate = useAppStore((s) => s.settings.speechRate)
  const speechTimerMin = useAppStore((s) => s.settings.speechTimerMin)
  const speechStopAtEnd = useAppStore((s) => s.settings.speechStopAtEnd)
  const replayScope = useAppStore((s) => s.settings.replayScope)
  const setSetting = useAppStore((s) => s.setSetting)
  const prefs = useAppStore((s) => s.settings.readerPrefs)
  const setPrefs = useCallback(
    (patch: Partial<ReaderPrefs>) => {
      setSetting('readerPrefs', { ...prefs, ...patch })
    },
    [prefs, setSetting],
  )

  const [doc, setDoc] = useState<ReadingDoc | null | undefined>(undefined)
  const [listening, setListening] = useState(false)
  const [paused, setPaused] = useState(false)
  const [resumeIdx, setResumeIdx] = useState<number | null>(null)
  const resumeRef = useRef<number | null>(null)
  const setResume = useCallback((i: number | null) => {
    resumeRef.current = i
    setResumeIdx(i)
  }, [])

  const sessionRef = useRef<ListenSession | null>(null)
  const listenRef = useRef(false)
  const rateRef = useRef(speechRate)
  rateRef.current = speechRate
  const scopeRef = useRef(replayScope)
  scopeRef.current = replayScope
  const timerMinRef = useRef(speechTimerMin)
  timerMinRef.current = speechTimerMin
  const stopAtEndRef = useRef(speechStopAtEnd)
  stopAtEndRef.current = speechStopAtEnd
  const pendingAdvanceRef = useRef(false)
  const pauseRemainRef = useRef<number | null>(null)
  const wechatWarnedRef = useRef(false)

  const [page, setPage] = useState(0)
  const [mode, setMode] = useState<Mode>('read')
  /** 综合控制中心：null = 关闭 */
  const [panelTab, setPanelTab] = useState<PanelTab | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [remainingSec, setRemainingSec] = useState<number | null>(null)
  /** 点击正文虚线笔记标识弹出的详情卡 */
  const [noteDetail, setNoteDetail] = useState<ReadingAnnotation | null>(null)

  /* ---------------- 单击查词弹窗（WordPopover，与学习卡/详情页同款） ---------------- */
  const [pop, setPop] = useState<{ raw: string; rect: DOMRect } | null>(null)
  const [popData, setPopData] = useState<{ data: ContentWord | null; matched: string | null } | null>(null)
  const [popLoading, setPopLoading] = useState(false)
  const popSeq = useRef(0)

  /** 单击英文单词 → 弹出 WordPopover（查词 + 查看详情入口），与全局查词体验统一 */
  function openWordPopover(raw: string, rect: DOMRect) {
    const seq = ++popSeq.current
    setPop({ raw, rect })
    setPopData(null)
    setPopLoading(true)
    lookupWordVariants(lemmaCandidates(raw))
      .then((hit) => {
        if (seq !== popSeq.current) return
        setPopData({ data: hit, matched: hit?.word ?? null })
        setPopLoading(false)
      })
      .catch(() => {
        if (seq !== popSeq.current) return
        setPopData({ data: null, matched: null })
        setPopLoading(false)
      })
  }

  function goWordDetail(w: string) {
    const t = w.trim()
    if (!t) return
    setPop(null)
    navigate(`/word/${encodeURIComponent(t)}`)
  }

  /* ---------------- 全文搜索与选区翻译（与 PDF 阅读器对齐） ---------------- */
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [translateOpen, setTranslateOpen] = useState(false)
  const [translateSource, setTranslateSource] = useState('')
  const [translateResult, setTranslateResult] = useState('')
  const [translateAttribution, setTranslateAttribution] = useState('')

  /* ---------------- 划词与批注 ---------------- */
  const [popup, setPopup] = useState<CapturedSelection | null>(null)
  const holdPopupRef = useRef(false)
  const thoughtTargetRef = useRef<CapturedSelection | null>(null)
  const [annotations, setAnnotations] = useState<ReadingAnnotation[] | null>(null)
  const [thoughtOpen, setThoughtOpen] = useState(false)
  const [thoughtText, setThoughtText] = useState('')
  const [toast, setToast] = useState('')
  const lastStyleRef = useRef<AnnotationStyle>('highlight')
  const lastColorRef = useRef<AnnotationColor>('yellow')
  /** 本次划词已创建过批注的 span key → annotation id，避免连续换色/线型时重复新建 */
  const annotatedKeysRef = useRef<Map<string, string>>(new Map())
  const [bookmarkBusy, setBookmarkBusy] = useState(false)
  const savingBookmark = useRef(false)

  /* ---------------- 默写状态 ---------------- */
  const [maskConfig, setMaskConfig] = useState<MaskConfig>(DEFAULT_MASK_CONFIG)
  const [manualKeys, setManualKeys] = useState<string[]>([])
  const [seed, setSeed] = useState(1)
  const [selecting, setSelecting] = useState(false)
  const [showCompare, setShowCompare] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [memoRunning, setMemoRunning] = useState(false)
  const [memoSeconds, setMemoSeconds] = useState(0)
  /** 睁眼：临时显示被隐藏的单词；闭眼（默认）正常默写 */
  const [revealHidden, setRevealHidden] = useState(false)
  const progressLoadedRef = useRef(false)

  /* ---------------- 录音状态 ---------------- */
  const recorderRef = useRef<RecordingSession | null>(null)
  const [recPhase, setRecPhase] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle')
  const recording = recPhase === 'recording'
  const [recSeconds, setRecSeconds] = useState(0)
  const [recs, setRecs] = useState<Recitation[]>([])
  const [recError, setRecError] = useState('')

  /* ---------------- 分页（按真实高度） ---------------- */
  const paragraphs = useMemo(
    () =>
      (doc?.content ?? '')
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [doc?.content],
  )

  const relations = useMemo(() => relationshipMap(doc, paragraphs),
    [doc?.id, doc?.chapters, doc?.type, doc?.source_id, doc?.source_site, paragraphs])
  const mapOpen = !!relations && location.hash === '#relationships'
  const closeMap = () => location.state?.fromPage
    ? navigate(-1) : navigate(location.pathname + location.search, { replace: true })
  function switchMap() {
    if (mapOpen) { closeMap(); return }
    if (listening && !paused) pauseListen()
    clearSelection()
    closeAllOverlays()
    setPop(null)
    navigate('#relationships', {state:{fromPage:true}})
  }
  const padX = MARGIN_PX[prefs.margin]
  const maxTextWidth = Math.min(800, COLUMN_EM[prefs.margin] * prefs.fontSize)
  const [avail, setAvail] = useState({ w: 0, h: 0, top: 16 })
  const contentW = Math.min(maxTextWidth, Math.max(0, avail.w - padX * 2))
  const [layoutProgress, setLayoutProgress] = useState<number | null>(null)
  const pageH = Math.max(prefs.fontSize * prefs.lineHeight + 1, avail.h - 2 * avail.top - NAV_RESERVE - 1)
  // 《平面国》的扉页是等宽字符画，始终完整保留在同一页。原文和持久化的段落坐标不变。
  const hasFrontispiece = doc?.source_site==='gutenberg' && doc.source_id==='201' &&
    paragraphs[2]?.replace(/\s+/g,' ')===flatlandTitle.replace(/\s+/g,' ')
  const plateSize = Math.min(14,contentW/41,pageH/22)
  const columnStyle = {
    maxWidth: maxTextWidth + padX * 2,
    paddingInline: padX,
    paddingTop: avail.top,
    fontSize: prefs.fontSize,
    lineHeight: prefs.lineHeight,
    fontFamily: FONT_STACKS[prefs.fontFamily],
  }
  const [fitPages, setFitPages] = useState<FitPage[] | null>(null)
  const positionRef = useRef<{ id: string; para: number; start: number } | null>(null)
  // 旧版进度只有按字符预算生成的页码。先还原该页首段，再换算到当前栏宽。
  const fallbackPages = useMemo<FitPage[]>(
    () => wholeParaPages(paragraphs, paginate(paragraphs)),
    [paragraphs],
  )
  /** 字体加载完成后再重测一次分页：避免系统字体未就绪导致测量偏低、整页溢出被裁（需求 5） */
  const [fontsReady, setFontsReady] = useState(false)
  useEffect(() => {
    let alive = true
    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(() => {
        if (alive) setFontsReady(true)
      })
    } else {
      setFontsReady(true)
    }
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!id) return
    // PDF 原件走独立只读阅读器；旧链接/其它入口误入时在这里分流，不让 PDF 掉进文本分页管线
    getReading(id).then((found) => {
      if (found?.type === 'pdf') {
        navigate(`/pdf/${id}`, { replace: true })
        return
      }
      setDoc(found)
    })
  }, [id, navigate])

  const loadAnnotations = useCallback(() => {
    if (!id) return
    getAnnotationsByDoc(id).then(setAnnotations).catch(() => setAnnotations([]))
  }, [id])

  useEffect(() => {
    loadAnnotations()
  }, [loadAnnotations])

  const toastTimer = useRef<number>()
  useEffect(() => () => window.clearTimeout(toastTimer.current), [])
  function showToast(msg: string) {
    window.clearTimeout(toastTimer.current)
    setToast(msg)
    toastTimer.current = window.setTimeout(() => setToast(''), 2400)
  }

  const docLang: LangKind = useMemo(() => detectLanguage(doc?.content ?? ''), [doc?.content])

  // 加载态没有内容区，等文档到达后再观察，包含顶栏换行导致的高度变化。
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const read = () => {
      const w = el.clientWidth, h = el.clientHeight
      const top = h < 540 ? 12 : w >= 700 ? 32 : 16
      setAvail(prev => prev.w === w && prev.h === h && prev.top === top ? prev : { w, h, top })
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [doc?.id])

  // 按真实高度分页：测量探针与正文同字号/行距/字体/宽度（字体就绪后重测一次）
  useLayoutEffect(() => {
    const probe = measureRef.current
    const stage = stageRef.current
    if (!probe || !stage || contentW <= 0 || avail.h <= 0 || paragraphs.length === 0) {
      setLayoutProgress(null)
      setFitPages(null)
      return
    }
    // 一页一屏：总可用高度扣除上下内边距 + 安全余量 + 底部导航栏高度
    // （导航栏为 fixed 浮层，弹出时会盖住底部，故分页末行必须预留其高度，严禁被遮挡/截断）
    probe.style.width = `${contentW}px`
    probe.style.fontSize = `${prefs.fontSize}px`
    probe.style.lineHeight = String(prefs.lineHeight)
    probe.style.fontFamily = FONT_STACKS[prefs.fontFamily]
    let last = { para: -1, start: 0, end: 0, height: 0 }
    const heightOf = (para: number, start: number, end: number) => {
      if (hasFrontispiece && para===2) return plateSize * 22
      if (para === last.para && start === last.start && end === last.end) return last.height
      probe.style.textIndent = prefs.indent && start === 0 ? `${INDENT_PX}px` : '0'
      // 必须测量**真实渲染出来的字符串**：正文按分句渲染、句间以一个空格拼接
      const raw = (paragraphs[para] ?? '').slice(start, end)
      probe.textContent = `${splitSentences(raw, { crossLanguage: true }).join(' ')} `
      const height = probe.getBoundingClientRect().height
      last = { para, start, end, height }
      return height
    }
    const steps = paginateSteps(paragraphs, heightOf, pageH)
    let timer = 0
    let nextIndicator = 0
    setLayoutProgress(0)
    function measureBatch() {
      const deadline = performance.now() + 6
      let result = steps.next()
      while (!result.done && performance.now() < deadline) result = steps.next()
      if (!result.done) {
        if (performance.now() >= nextIndicator) {
          setLayoutProgress(Math.min(99, Math.floor(100 * result.value / paragraphs.length)))
          nextIndicator = performance.now() + 100
        }
        timer = window.setTimeout(measureBatch, 0)
        return
      }
      const pages = result.value
      probe!.textContent = ''
      const oldPage = doc?.last_page ?? doc?.dictation?.page ?? 0
      const previous = positionRef.current
      const anchor = previous && previous.id === doc?.id ? previous :
        doc?.last_position ?? fallbackPages[oldPage]?.frags[0]
      setPage(pageForPosition(pages, anchor ?? { para: -1, start: 0 }, oldPage))
      setFitPages(pages)
      setLayoutProgress(null)
    }
    timer = window.setTimeout(measureBatch, 0)
    return () => {
      window.clearTimeout(timer)
      probe.textContent = ''
    }
  }, [
    paragraphs,
    doc?.id,
    doc?.last_page,
    doc?.last_position?.para,
    doc?.last_position?.start,
    doc?.dictation?.page,
    fallbackPages,
    prefs.fontSize,
    prefs.lineHeight,
    prefs.margin,
    prefs.fontFamily,
    prefs.indent,
    contentW,
    avail.top,
    avail.h,
    fontsReady,
  ])

  const pages = fitPages && fitPages.length > 0 ? fitPages : fallbackPages
  const pageCount = pages.length

  /** 段落下标 → 页下标 */
  const paraPage = useMemo(() => paraToPageMap(pages, paragraphs.length), [pages, paragraphs.length])

  /** 当前页的段落下标（有序去重） */
  const pageParas = useMemo(() => {
    const pg = pages[page]
    if (!pg) return [] as number[]
    const seen = new Set<number>()
    const out: number[] = []
    for (const f of pg.frags) {
      if (!seen.has(f.para)) {
        seen.add(f.para)
        out.push(f.para)
      }
    }
    return out
  }, [pages, page])

  const pageParagraphs = useMemo(() => pageParas.map((p) => paragraphs[p] ?? ''), [pageParas, paragraphs])

  /** 全文搜索索引：按当前分页方案拼每页文本，不额外存一份数据 */
  const pageTexts = useMemo(
    () => searchOpen ? pages.map(pg => pg.frags.map(f => paragraphs[f.para]?.slice(f.start, f.end) ?? '').join('\n')) : [],
    [searchOpen, pages, paragraphs],
  )
  const searchHits = useMemo(
    () => (searchOpen ? searchPages(pageTexts, searchQuery) : []),
    [searchOpen, pageTexts, searchQuery],
  )
  const basePara = pageParas[0] ?? 0
  const lastPara = pageParas[pageParas.length - 1] ?? 0

  // 连续滑动时合并进度写入。离开、切换书籍或进入后台时立即保存最后位置。
  const pendingSave = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const flush = () => pendingSave.current?.()
    const onVisibility = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [doc?.id])

  useLayoutEffect(() => {
    const first = fitPages?.[page]?.frags[0]
    if (!doc || !fitPages || !first || isPendingDiscoveredBody(doc)) return
    // 保留原字符，反复缩放窗口不会逐页向前漂移。用户翻页后才选择新的首字符。
    const prev = positionRef.current
    const saved = prev?.id === doc.id ? prev : doc.last_position
    const { para, start } = saved && pageContains(fitPages[page], saved) ? saved : first
    positionRef.current = { id: doc.id, para, start }
    const save = () => {
      if (pendingSave.current !== save) return
      pendingSave.current = null
      void updateReadingPage(doc.id, page, { para, start }).catch(() => showToast('阅读进度保存失败'))
    }
    pendingSave.current = save
    const timer = window.setTimeout(save, 180)
    return () => window.clearTimeout(timer)
  }, [doc?.id, page, fitPages])

  useLayoutEffect(() => {
    // 只在重排或进入滚动模式时定位，避免正常滚动触发回跳。
    if (fitPages && prefs.pageMode === 'scroll' && mode === 'read') flipRef.current?.scrollToPage(page)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitPages, prefs.pageMode, mode])

  useEffect(() => {
    if (!doc || isPendingDiscoveredBody(doc)) return
    const tick = window.setInterval(() => {
      if (!listenRef.current && document.visibilityState === 'visible' && mode === 'read') {
        addReadingTime(15)
      }
    }, 15_000)
    return () => window.clearInterval(tick)
  }, [doc, mode])

  // 默写时长：学习时间的「默写」子分支。计时器运行中（点锁自动开始/输入框聚焦自动续走）
  // 且处于记忆模式时按 15s 心跳入账，与阅读时长同表分列、互不混算。
  useEffect(() => {
    if (!doc || isPendingDiscoveredBody(doc)) return
    const tick = window.setInterval(() => {
      if (memoRunning && document.visibilityState === 'visible' && mode !== 'read') {
        addDictationTime(15)
      }
    }, 15_000)
    return () => window.clearInterval(tick)
  }, [doc, memoRunning, mode])

  /* ---------------- 恢复 / 保存默写进度 ---------------- */
  useEffect(() => {
    if (!doc || isPendingDiscoveredBody(doc) || progressLoadedRef.current) return
    progressLoadedRef.current = true
    const p = doc.dictation
    if (!p) return
    setMaskConfig({
      mode: p.mode ?? DEFAULT_MASK_CONFIG.mode,
      ratio: p.ratio ?? DEFAULT_MASK_CONFIG.ratio,
      hidePunctuation: p.hidePunctuation ?? false,
      target: p.target ?? 'all',
    })
    setManualKeys(p.manualKeys ?? [])
    setSeed(p.seed ?? 1)
    setValues(p.values ?? {})
  }, [doc])

  useEffect(() => {
    if (!doc || isPendingDiscoveredBody(doc) || !progressLoadedRef.current) return
    const t = window.setTimeout(() => {
      saveDictationProgress(doc.id, {
        mode: maskConfig.mode,
        ratio: maskConfig.ratio,
        hidePunctuation: maskConfig.hidePunctuation,
        target: maskConfig.target ?? 'all',
        manualKeys,
        seed,
        page,
        values,
      })
    }, 500)
    return () => window.clearTimeout(t)
  }, [doc, maskConfig, manualKeys, seed, page, values])

  /* ---------------- 计时器 ---------------- */
  useEffect(() => {
    if (!memoRunning) return
    const t = window.setInterval(() => setMemoSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [memoRunning])

  useEffect(() => {
    if (!recording) return
    const t = window.setInterval(() => setRecSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [recording])

  useEffect(() => {
    setRecPhase('idle')
    return () => {
      recorderRef.current?.dispose()
      recorderRef.current = null
    }
  }, [id, mode])

  useEffect(
    () => () => {
      const s = sessionRef.current
      if (s) {
        audioBus.release(s.holder)
        s.stop()
        sessionRef.current = null
      }
    },
    [],
  )

  /* ---------------- 分句 / 划线 / 听书计划 ---------------- */
  const pageSentences = useMemo(
    () => pageParagraphs.map((p) => splitSentences(p, { crossLanguage: true })),
    [pageParagraphs],
  )

  const annotationsByPara = useMemo(() => {
    const map = new Map<number, ReadingAnnotation[]>()
    for (const ann of annotations ?? []) {
      const bucket = map.get(ann.para)
      if (bucket) bucket.push(ann)
      else map.set(ann.para, [ann])
    }
    return map
  }, [annotations])

  const isBilingual = useMemo(() => detectBilingual(paragraphs), [paragraphs])

  const hidden = useMemo(
    () => mode === 'read' ? new Set<string>() : buildMaskPlan(pageParagraphs, maskConfig, manualKeys, seed, docLang),
    [mode, pageParagraphs, maskConfig, manualKeys, seed, docLang],
  )
  const slots = useMemo(
    () => mode === 'read' ? [] : collectSlots(pageParagraphs, hidden, docLang),
    [mode, pageParagraphs, hidden, docLang],
  )

  const prefix = `${page}:`
  const localValues = useMemo(() => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(values)) {
      if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v
    }
    return out
  }, [values, prefix])

  const stats = useMemo(
    () => dictationStats(slots.map((s) => ({ target: s.target, value: localValues[s.key] ?? '' }))),
    [slots, localValues],
  )

  const handleSlotChange = useCallback(
    (localKey: string, v: string) => {
      setValues((prev) => ({ ...prev, [`${prefix}${localKey}`]: v }))
      setShowCompare(false)
    },
    [prefix],
  )

  const handleToggleSlot = useCallback((localKey: string) => {
    setManualKeys((prev) =>
      prev.includes(localKey) ? prev.filter((k) => k !== localKey) : [...prev, localKey],
    )
  }, [])

  /* ---------------- 听书 ---------------- */
  const listenUnits = useMemo<ListenUnit[]>(
    () => buildListenUnits(pageSentences, { rate: speechRate }),
    [pageSentences, speechRate],
  )

  useEffect(() => {
    if (!pendingAdvanceRef.current) return
    if (listenUnits.length === 0) return
    pendingAdvanceRef.current = false
    startFrom(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenUnits])

  const timerRunning = remainingSec !== null
  useEffect(() => {
    if (!timerRunning) return
    const t = window.setInterval(() => {
      setRemainingSec((s) => (s === null ? null : Math.max(0, s - 1)))
    }, 1000)
    return () => window.clearInterval(t)
  }, [timerRunning])

  useEffect(() => {
    if (remainingSec === 0) {
      stopListen()
      showToast('听书已按定时关闭')
      setRemainingSec(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingSec])

  const [activeKey, setActiveKey] = useState('')
  const listenStartRef = useRef(0)

  const unitKey = useCallback(
    (i: number) => {
      const u = listenUnits[i]
      return u ? `${u.para}:${u.sent ?? 0}` : ''
    },
    [listenUnits],
  )

  function makeSession(): ListenSession {
    const session = new ListenSession({
      rate: () => rateRef.current,
      onIndex: (i) => setActiveKey(i < 0 ? '' : unitKey(i)),
      onSpeechFailure: () => {
        stopListen()
        showToast('朗读未能启动，请检查设备语音包和声音权限')
      },
      onEnd: () => {
        audioBus.release(session.holder)
        sessionRef.current = null
        listenRef.current = false
        accountListenTime()
        setActiveKey('')
        setResume(null)
        // 「本集结束后关闭」未开启且还有下一页 → 自动续读下一章
        if (!stopAtEndRef.current && pageRef.current < pageCountRef.current - 1) {
          pendingAdvanceRef.current = true
          setPaused(false)
          setListening(true)
          setPage((p) => p + 1)
          return
        }
        if (stopAtEndRef.current) showToast('已读完本集，听书停止')
        setListening(false)
        setPaused(false)
        setRemainingSec(null)
      },
    })
    return session
  }

  const pageRef = useRef(0)
  pageRef.current = page
  const pageCountRef = useRef(0)
  pageCountRef.current = pages.length

  function accountListenTime() {
    if (!listenStartRef.current) return
    const sec = Math.round((Date.now() - listenStartRef.current) / 1000)
    listenStartRef.current = 0
    if (sec > 0) addReadingTime(sec)
  }

  function stopListen() {
    const s = sessionRef.current
    if (s) {
      audioBus.release(s.holder)
      s.stop()
      sessionRef.current = null
    }
    listenRef.current = false
    pendingAdvanceRef.current = false
    pauseRemainRef.current = null
    accountListenTime()
    setListening(false)
    setPaused(false)
    setResume(null)
    setActiveKey('')
    setRemainingSec(null)
  }

  function pauseListen() {
    const s = sessionRef.current
    if (!s) return
    setResume(s.index)
    s.pause()
    listenRef.current = false
    accountListenTime()
    pauseRemainRef.current = remainingSec
    setRemainingSec(null)
    setListening(true)
    setPaused(true)
  }

  function resumeListen() {
    const s = sessionRef.current
    if (!s) {
      startFrom(resumeRef.current ?? 0)
      return
    }
    listenRef.current = true
    listenStartRef.current = Date.now()
    setPaused(false)
    if (pauseRemainRef.current !== null) {
      setRemainingSec(pauseRemainRef.current)
      pauseRemainRef.current = null
    }
    s.resume()
  }

  function toggleListen() {
    if (!listening) {
      if (isWeChatBrowser() && !wechatWarnedRef.current) {
        wechatWarnedRef.current = true
        showToast('微信内听书可能无声，请点右上角「···」→ 在浏览器打开')
      }
      startFrom(resumeRef.current ?? 0)
      return
    }
    if (paused) {
      resumeListen()
      return
    }
    pauseListen()
  }

  function startFrom(i: number, stopAt: number | null = null) {
    if (!isSpeechSupported() || listenUnits.length === 0) return
    let session = sessionRef.current
    const fresh = !session
    if (!session) {
      session = makeSession()
      sessionRef.current = session
    }
    listenRef.current = true
    listenStartRef.current = Date.now()
    setListening(true)
    setPaused(false)
    if (fresh && timerMinRef.current > 0) setRemainingSec(timerMinRef.current * 60)
    audioBus.claim(session.holder)
    session.start(listenUnits, i, stopAt)
  }

  function replaySentence(fragIdx: number, si: number) {
    const idx = firstUnitIndexOfSentence(listenUnits, fragIdx, si)
    if (idx < 0) return
    const stopAt = scopeRef.current === 'single' ? lastUnitIndexOfSentence(listenUnits, fragIdx, si) : null
    cancelSpeech()
    setPop(null)
    const selection = typeof window === 'undefined' ? null : window.getSelection()
    if (selection && !selection.isCollapsed) selection.removeAllRanges()
    startFrom(idx, stopAt)
  }

  function handleEdit() {
    if (!doc) return
    stopListen()
    navigate('/import', { state: { editId: doc.id, title: doc.title, content: doc.content } })
  }

  /* ---------------- 翻页 / 面板 ---------------- */
  function gotoPage(p: number) {
    stopListen()
    setPage(Math.min(Math.max(p, 0), Math.max(0, pages.length - 1)))
    setShowCompare(false)
    setPopup(null)
    setPop(null)
    clearSelection()
    if (prefs.pageMode === 'scroll') flipRef.current?.scrollToPage(Math.min(Math.max(p, 0), Math.max(0, pages.length - 1)))
  }

  function hideControls() {
    setNavOpen(false)
    setPanelTab(null)
  }

  function handlePageCommit(p: number) {
    if (p !== page) hideControls()
    setPage(p)
  }

  /**
   * 单击正文：强制清除选区 + Toggle 导航栏（V3.3 细化）。
   * 只切换导航栏显隐，默认不弹出任何面板（阅读/记忆等需点对应图标才出现）。
   */
  function togglePanel() {
    // 存在活跃选区（刚划完词）时，单击不响应、不清选区，交还划词菜单处理
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    clearSelection()
    setPopup(null)
    setNavOpen((v) => !v)
    setPanelTab(null)
  }


  /** 全局弹窗关闭：清空导航栏 + 设置面板 + 划线菜单，恢复纯阅读（点空白处 / 遮罩触发） */
  function closeAllOverlays() {
    setNavOpen(false)
    setPanelTab(null)
    setPopup(null)
    setPop(null)
    clearSelection()
  }

  useEffect(() => {
    if (mode !== 'read') return
    function onKey(e: KeyboardEvent) {
      if (location.hash === '#details' || document.querySelector('dialog[open]')) return
      if (mapOpen) {
        if (e.key === 'Escape') closeMap()
        return
      }
      if (e.key === 'Escape') {
        closeAllOverlays()
        return
      }
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true],[role=slider]')) return
      const delta = ['ArrowLeft', 'PageUp'].includes(e.key) ? -1 : ['ArrowRight', 'PageDown'].includes(e.key) ? 1 : 0
      if (delta && page + delta >= 0 && page + delta < pages.length) {
        e.preventDefault()
        hideControls()
        gotoPage(page + delta)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, page, pages.length, prefs.pageMode, mapOpen, location.hash])

  /* ---------------- 划词选区监听 ---------------- */
  useEffect(() => {
    if (mode !== 'read') return
    let timer = 0
    // 手指/鼠标按着期间不弹菜单：长按选完、抬起后再弹（pointer + touch 双通道判定）
    let pressing = false
    function check() {
      const root = rootRef.current
      if (!root) return
      const captured = captureSelection(root)
      if (captured) setPopup(captured)
      else if (!holdPopupRef.current) setPopup(null)
    }
    function onChange() {
      if (pressing) return // 还按着屏幕：先不弹
      window.clearTimeout(timer)
      timer = window.setTimeout(check, 150)
    }
    function press() {
      pressing = true
    }
    function release() {
      if (!pressing) return
      pressing = false
      // 抬起后稍等一拍再查选区（长按产生的选区此时已就绪）
      window.clearTimeout(timer)
      timer = window.setTimeout(check, 60)
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('touchstart', press, true)
    window.addEventListener('touchend', release, true)
    document.addEventListener('selectionchange', onChange)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('touchstart', press, true)
      window.removeEventListener('touchend', release, true)
      document.removeEventListener('selectionchange', onChange)
      window.clearTimeout(timer)
    }
  }, [mode])

  async function handleCopySelection() {
    if (!popup) return
    holdPopupRef.current = false
    try {
      await navigator.clipboard.writeText(popup.text)
      showToast('已复制')
    } catch {
      showToast('复制失败：当前环境不支持剪贴板')
    }
  }

  /** 选区翻译：本地语料精确查找。未命中保持未收录，不调用在线翻译、不编造译文。 */
  async function handleTranslateSelection() {
    if (!popup) return
    const text = popup.text.trim()
    if (!text) return
    holdPopupRef.current = false
    setTranslateSource(text)
    setTranslateResult('正在查找本地语料…')
    setTranslateAttribution('')
    setTranslateOpen(true)
    try {
      const hit = await lookupLocal(text)
      setTranslateResult(hit?.text ?? LOCAL_TRANSLATION_MISSING)
      setTranslateAttribution(hit?.attribution ?? '')
    } catch (err) {
      setTranslateResult(`翻译失败：${err instanceof Error ? err.message : String(err)}`)
      setTranslateAttribution('')
    }
  }

  function handleListenSelection() {
    if (!popup) return
    holdPopupRef.current = false
    const lang = detectLanguage(popup.text)
    const tag = lang === 'zh' ? 'zh-CN' : lang === 'en' ? 'en-US' : undefined
    clearSelection()
    setPopup(null)
    showToast('正在准备朗读…')
    void speakFocused(popup.text, false, undefined, tag, () => showToast('正在朗读…'), () => showToast('正在加载本地英语语音…')).then(ok => {
      if (!ok) showToast('无法朗读，请检查系统语音包或换用系统浏览器')
    }).catch(() => showToast('朗读失败，请重试'))
  }

  async function handleAnnotate(style: AnnotationStyle, color: AnnotationColor) {
    const s = popup
    if (!s || !doc) return
    holdPopupRef.current = true // 菜单保持打开：选颜色/线型实时生效，允许继续修改，点外部才关
    lastStyleRef.current = style
    lastColorRef.current = color
    for (const span of s.spans) {
      const paraText = paragraphs[span.para] ?? ''
      const key = `${span.para}:${span.start}:${span.end}`
      const existingId = annotatedKeysRef.current.get(key)
      if (existingId) {
        await updateAnnotation(existingId, { style, color })
      } else {
        const created = await addAnnotation({
          doc_id: doc.id,
          page: paraPage[span.para] ?? 0,
          para: span.para,
          start: span.start,
          end: span.end,
          text: paraText.slice(span.start, span.end),
          kind: 'underline',
          style,
          color,
        })
        annotatedKeysRef.current.set(key, created.id)
      }
    }
    loadAnnotations()
    showToast('已划线')
  }

  function openThought() {
    if (!popup) return
    thoughtTargetRef.current = popup
    holdPopupRef.current = true
    setThoughtText('')
    setThoughtOpen(true)
  }

  function closeThought() {
    setThoughtOpen(false)
    holdPopupRef.current = false
    thoughtTargetRef.current = null
    clearSelection()
    setPopup(null)
  }

  async function saveThought() {
    const target = thoughtTargetRef.current
    if (!target || !doc) return
    const text = thoughtText.trim()
    if (!text) return
    const first = target.spans[0]
    await addAnnotation({
      doc_id: doc.id,
      page: paraPage[first.para] ?? 0,
      para: first.para,
      start: first.start,
      end: first.end,
      text: target.text,
      kind: 'thought',
      thought: text,
    })
    closeThought()
    setThoughtText('')
    loadAnnotations()
    showToast('想法已保存，可在「笔记」里查看')
  }

  function handleFeedback() {
    holdPopupRef.current = false
    window.location.href = FEEDBACK_MAILTO
    showToast('正在打开邮件；若无反应可复制邮箱 2878747585@qq.com')
  }

  /* ---------------- 书签 ---------------- */
  const bookmarks = useMemo(() => (doc?.bookmarks ?? []).map(b => ({
    ...b,
    page: pageForPosition(pages, { para: b.para, start: b.start ?? 0 }, b.page),
  })), [pages, doc?.bookmarks])
  const pageBookmark = bookmarks.find(b => b.page === page)

  async function deleteBookmark(bookmarkId: string) {
    if (!doc) return
    await removeBookmark(doc.id, bookmarkId)
    setDoc(current => current?.id === doc.id
      ? { ...current, bookmarks: current.bookmarks?.filter(b => b.id !== bookmarkId) } : current)
  }

  async function toggleBookmark() {
    if (!doc || savingBookmark.current || mapOpen) return
    savingBookmark.current = true
    setBookmarkBusy(true)
    try {
      if (pageBookmark) {
        await deleteBookmark(pageBookmark.id)
        showToast('已取消书签')
      } else {
        const added = await addBookmark(doc.id, page, basePara, pages[page]?.frags[0]?.start ?? 0)
        setDoc(current => current?.id === doc.id && !current.bookmarks?.some(b => b.id === added.id)
          ? { ...current, bookmarks: [...(current.bookmarks ?? []), added] } : current)
        showToast('已添加书签')
      }
    } catch {
      showToast('书签未能保存，请重试')
    } finally {
      savingBookmark.current = false
      setBookmarkBusy(false)
    }
  }

  /* ---------------- 默写控制 ---------------- */
  function resetPage() {
    setValues((prev) => {
      const next: Record<string, string> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v
      }
      return next
    })
    setMemoSeconds(0)
    setMemoRunning(false)
    setShowCompare(false)
  }

  /* ---------------- 录音 ---------------- */
  const loadRecs = useCallback(() => {
    if (!id) return
    getRecitationsByDoc(id).then(setRecs)
  }, [id])

  useEffect(() => {
    loadRecs()
  }, [loadRecs])

  async function startRec() {
    if (recorderRef.current) return
    setRecError('')
    stopListen()
    cancelSpeech()
    const rec = createRecorderSession()
    recorderRef.current = rec
    setRecPhase('starting')
    try {
      await rec.start()
      if (recorderRef.current !== rec) { rec.dispose(); return }
      setRecSeconds(0)
      setRecPhase('recording')
    } catch (err) {
      rec.dispose()
      if (recorderRef.current !== rec) return
      recorderRef.current = null
      setRecPhase('idle')
      setRecError(err instanceof Error && err.name === 'NotAllowedError' ? '请在浏览器中允许麦克风权限' : '无法开始录音，请检查麦克风')
    }
  }

  async function stopRec() {
    const rec = recorderRef.current
    if (!rec || !recording || !doc) return
    setRecPhase('saving')
    try {
      const { blob, durationMs, mediaType } = await rec.stop()
      if (recorderRef.current !== rec) return
      if (!blob.size) throw new Error('未录到声音，请重试')
      await addRecitation({
        blob, duration_ms: durationMs, media_type: mediaType,
        title: recitationTitle(durationMs), doc_id: doc.id, doc_title: doc.title, page,
      })
      if (recorderRef.current === rec) {
        loadRecs()
        showToast('录音已保存，点击下方播放键回听')
      }
    } catch (err) {
      if (recorderRef.current === rec) setRecError(err instanceof Error ? err.message : '录音保存失败')
    } finally {
      rec.dispose()
      if (recorderRef.current === rec) {
        recorderRef.current = null
        setRecPhase('idle')
      }
    }
  }

  async function removeRec(rid: string) {
    await deleteRecitation(rid)
    loadRecs()
  }

  /* ============================ 正文渲染 ============================ */

  /**
   * 渲染一个片段（fragment）：段内 [start, end) 的文本。
   * 坐标：段内偏移以**整段**为准（ann 用整段偏移；片段渲染时平移 -start），
   * `data-para-start` 记下片段起点，selectionCapture 据此还原整段坐标。
   */
  // 操作始终使用当前页的听书与查词状态，已排好的正文可以跨页复用。
  const actions = useRef({ pageParas, replaySentence, toggleListen, openWordPopover, togglePanel, listening })
  useLayoutEffect(() => {
    actions.current = { pageParas, replaySentence, toggleListen, openWordPopover, togglePanel, listening }
  })
  const activePara = activeKey ? pageParas[Number(activeKey.split(':')[0])] : undefined
  const activeSentence = activePara === undefined ? '' : activePara + ':' + activeKey.split(':')[1]
  function highlightFor(chunk: TextChunk) {
    return activeSentence && chunk.frags.some(f => f.para === activePara) ? activeSentence : ''
  }
  const renderFragment = useCallback((frag: TextChunk['frags'][number], highlight: string) => {
    if(hasFrontispiece && frag.para===2) return (
      <pre key="title-plate" data-para={2} data-para-start="0" className="mx-auto w-fit max-w-full"
        style={{fontSize:plateSize,lineHeight:1.2,whiteSpace:'pre',height:plateSize*22}}>{flatlandTitle}</pre>
    )
    const full = paragraphs[frag.para] ?? ''
    const text = full.slice(frag.start, frag.end)
    const sents = splitSentences(text, { crossLanguage: true })
    const base = frag.start
    const paraAnns = annotationsByPara.get(frag.para) ?? []

    // 句子在片段坐标系中的起始偏移（每句后跟一个空格）
    const sentOffsets: number[] = []
    let acc = 0
    for (const s of sents) {
      sentOffsets.push(acc)
      acc += s.length + 1
    }

    return (
      <p
        key={`${frag.para}:${frag.start}`}
        data-para={frag.para}
        data-para-start={frag.start}
        className={cn(
          'whitespace-pre-wrap break-words',
          prefs.indent && frag.start === 0 && 'indent-8',
        )}
      >
        {sents.map((s, si) => {
          const active = highlight === `${frag.para}:${si}`
          return (
            <span
              key={`${frag.para}:${frag.start}:${si}`}
              onClick={(e) => {
                if (active && actions.current.listening) {
                  e.stopPropagation()
                  actions.current.toggleListen()
                }
              }}
              onDoubleClick={() => {
                const current = actions.current
                const pi = current.pageParas.indexOf(frag.para)
                if (pi >= 0 && isSpeechSupported()) current.replaySentence(pi, si)
              }}
              title="双击整句从这句开始朗读"
              className={cn('rounded transition-colors', active ? 'bg-accent/25' : 'hover:bg-secondary/60')}
            >
              {renderTokens(s, s, sentOffsets[si], base, paraAnns, active)}
              {' '}
            </span>
          )
        })}
      </p>
    )
  }, [paragraphs, annotationsByPara, docLang, prefs.indent, hasFrontispiece, plateSize])

  /** 渲染一句的 token 流，并把划线区间叠到 token 上（区间为整段坐标，渲染时平移 base） */
  function renderTokens(
    display: string,
    context: string,
    sentOffset: number,
    base: number,
    paraAnns: ReadingAnnotation[],
    activeSentence: boolean,
  ) {
    let tokAcc = 0
    return tokenize(display, docLang).map((tk, j) => {
      const tokStart = sentOffset + tokAcc
      tokAcc += tk.t.length
      const ranges = !paraAnns.length ? [] : paraAnns
        .map((a) => ({ start: a.start - base - tokStart, end: a.end - base - tokStart, ann: a }))
        .filter((r) => r.end > 0 && r.start < tk.t.length)

      const content =
        ranges.length === 0
          ? tk.t
          : splitByRanges(tk.t, ranges).map((seg, k) => {
              if (seg.anns.length === 0) return <span key={k}>{seg.text}</span>
              const top = seg.anns[seg.anns.length - 1]
              // 笔记（想法）：点虚线文字 → 弹笔记详情（不再弹设置面板）
              const onNote = top.kind === 'thought'
                ? (e: React.MouseEvent) => {
                    e.stopPropagation()
                    setNoteDetail(top)
                  }
                : undefined
              return (
                <span key={k} style={annotationCss(top)} onClick={onNote}>
                  {seg.text}
                </span>
              )
            })

      if (!tk.word) return <span key={j}>{content}</span>

      const raw = stripWordPunct(tk.t)
      return (
        <span
          key={j}
          onClick={(e) => {
            if (activeSentence && actions.current.listening) return
            e.stopPropagation()
            // 单击英文单词 → 弹出查词窗（查词 + 查看详情入口），与全局体验统一
            if (raw) {
              actions.current.openWordPopover(raw, e.currentTarget.getBoundingClientRect())
            } else {
              actions.current.togglePanel()
            }
          }}
          className="cursor-pointer rounded transition-colors hover:bg-primary/15 active:bg-primary/25"
          title="点击查词"
        >
          {content}
        </span>
      )
    })
  }

  /** 分页模式：渲染第 i 页（按实测碎片） */
  function renderPageContent(i: number) {
    const pg = pages[i]
    if (!pg) return null
    return (
      <article
        className="reader-page mx-auto w-full space-y-4"
        style={{ ...columnStyle, paddingTop: avail.top + (i < pages.length - 1 && pg.usedHeight
          ? Math.max(0, (pageH - pg.usedHeight) / 2) : 0),
          paddingBottom: NAV_RESERVE + avail.top }}
      >
        <TextBlock chunk={pg} active={highlightFor(pg)} render={renderFragment} />
      </article>
    )
  }

  /** 滚动模式：渲染整篇（整段不拆；页码按滚动位置反算） */
  const scrollChunks = useMemo(() => {
    const blocks: TextChunk[] = []
    if (prefs.pageMode === 'scroll') {
      paragraphs.forEach((text, para) => {
        if (para % 32 === 0) blocks.push({ frags: [] })
        blocks[blocks.length - 1].frags.push({ para, start: 0, end: text.length })
      })
    }
    return blocks
  }, [paragraphs, prefs.pageMode])
  function renderScrollContent() {
    return (
      <article
        className="reader-scroll mx-auto w-full space-y-4"
        style={{ ...columnStyle, paddingBottom: NAV_RESERVE + avail.top }}
      >
        {scrollChunks.map((chunk, idx) => (
          <TextBlock key={idx} chunk={chunk} active={highlightFor(chunk)} render={renderFragment} />
        ))}
      </article>
    )
  }

  if (doc === undefined) return <div className="p-6 text-sm text-muted-foreground">加载中…</div>
  if (doc === null) {
    return <EmptyState icon={BookOpen} title="素材不存在" description="该导入素材可能已被删除。" />
  }
  if (isPendingDiscoveredBody(doc)) {
    return (
      <EmptyState
        icon={BookOpen}
        title="正文待接入"
        description="来自发现书库，全文阅读待线4/PG 接入，当前仅支持入架收藏"
        action={
          <Button
            variant="outline"
            aria-label="返回"
            title="返回"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
          >
            返回
          </Button>
        }
      />
    )
  }

  const chapters = doc.chapters ?? []
  const brightness = prefs.brightness < 0.99 ? { filter: `brightness(${prefs.brightness})` } : undefined
  const chapterItems = chapters.map((c) => ({ title: c.title, page: paraPage[c.para] ?? 0 }))

  return (
    <div
      ref={rootRef}
      className={cn('reader-surface flex h-[100dvh] flex-col', doc.type==='book' && 'book-reading', `reader-theme-${prefs.theme}`)}
      data-testid="reader-root"
    >
      <div className={cn('reader-paper', mapOpen && 'map-open')} style={doc.type==='book'?{maxWidth:Math.max(776,maxTextWidth+padX*2+96)}:undefined}>
        <BookmarkRibbon marked={!!pageBookmark} scroll={prefs.pageMode==='scroll'}
          enabled={mode==='read' && !mapOpen && location.hash!=='#details' && !panelTab && !popup && !pop &&
            !searchOpen && !thoughtOpen && !translateOpen && !noteDetail}
          onToggle={()=>void toggleBookmark()} />
        {/* 书名和章节共用一个详情入口 */}
        <header className="safe-top shrink-0 border-b border-current/10 px-3 py-2">
          <div className="reader-toolbar mx-auto flex max-w-3xl flex-wrap items-center gap-1 sm:gap-2">
            <button
              onClick={() => mapOpen ? closeMap() : navigate(-1)}
              aria-label="返回"
              title="返回"
              className="text-muted-foreground touch-target"
            >
              <ArrowLeft className="h-6 w-6" />
            </button>
            {doc.type==='book' ? <ReaderBookTitle doc={doc} first={basePara} last={lastPara}
              scroll={mode==='read' && prefs.pageMode==='scroll'}
              onShelfChanged={()=>{ void getReading(doc.id).then(fresh=>{ if(fresh)setDoc(fresh) }) }}/> :
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{doc.title}</div>
              <div className="reader-muted flex flex-wrap items-center gap-x-2 text-xs">
                <span className="hidden sm:inline">{LANG_LABEL[docLang]} · {unitLabel(docLang, doc.word_count)} ·{' '}
                {doc.type === 'audio'
                  ? (doc.media_type ?? '').startsWith('video/')
                    ? '视频'
                    : '音频'
                  : doc.type === 'transcript'
                      ? '字幕'
                      : '文章'}
                {chapters.length > 0 ? ` · ${chapters.length} 章` : ''}</span>
                <span>第 {page + 1}/{pages.length} 页</span>

              </div>
            </div>}
            <IconAction label="搜索全文" onClick={() => setSearchOpen(true)}>
              <Search className="h-4 w-4" />
            </IconAction>
            {/* 仅「文章」可编辑：导入的书籍（TXT/EPUB）不支持编辑原文 */}
            {doc.type === 'article' && (
              <IconAction label="编辑原文" onClick={handleEdit}>
                <Pencil className="h-4 w-4" />
              </IconAction>
            )}
            {isSpeechSupported() && (
              <IconAction
                label={
                  listening
                    ? paused
                      ? '继续听书'
                      : '暂停听书'
                    : resumeIdx !== null
                      ? '从上次停下的句子续听'
                      : '从头听书'
                }
                secondary={!listening}
                active={listening && !paused}
                onClick={toggleListen}
              >
                {listening && !paused ? <Pause className="h-4 w-4" /> : <Headphones className="h-4 w-4" />}
              </IconAction>
            )}
            {listening && remainingSec !== null && (
              <span className="reader-audio-extra shrink-0 rounded-full bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary">
                {fmtDuration(remainingSec * 1000)}
              </span>
            )}
            {listening && (
              <IconAction secondary label="停止听书" onClick={stopListen}>
                <Square className="h-4 w-4" />
              </IconAction>
            )}
            {relations && mode==='read' && <button type="button" className="relationship-toggle touch-target"
              title={mapOpen?'返回原文位置':'人物关系图'}
              aria-label={mapOpen?'返回原文位置':'人物关系图'} aria-pressed={mapOpen}
              onClick={switchMap}>
              {mapOpen?<BookOpenText size={19}/>:<Network size={18}/>}
            </button>}
          </div>
        </header>

        {/* 内容区（固定高度：视口高 - 顶栏；测量探针也挂在这里） */}
        <div
          ref={stageRef}
          className="relative flex min-h-0 flex-1 flex-col"
          style={brightness}
          onClickCapture={e => {
            if (panelTab && !popup && mode === 'read' && !mapOpen) {
              e.stopPropagation()
              hideControls()
            }
          }}
          onContextMenu={(e) => {
            // 划词：屏蔽系统原生「复制 / 搜索」菜单，只允许自定义划词弹窗
            const t = e.target as HTMLElement
            if (t.closest('input,textarea,[contenteditable="true"]')) return
            e.preventDefault()
          }}
        >
          <div ref={measureRef} className="measure-probe" aria-hidden />
          {mapOpen && relations && <RelationshipPage map={relations}/>}

          {mode === 'read' ? (
            <PageFlipContainer
              pageMode={prefs.pageMode}
              page={page}
              pageCount={pages.length}
              gesturesDisabled={
                mapOpen || popup !== null ||
                translateOpen ||
                thoughtOpen ||
                searchOpen ||
                pop !== null
              }
              onPage={handlePageCommit}
              onReadingScroll={navOpen ? hideControls : undefined}
              onTapCenter={togglePanel}
              renderPage={renderPageContent}
              renderScroll={renderScrollContent}
              handleRef={flipRef}
            />
          ) : (
            <div
              className="reader-nobar min-h-0 flex-1 overflow-y-auto px-4 pb-14 pt-4"
              onClick={(e) => {
                const t = e.target as HTMLElement
                if (t.closest('input,textarea,button,select,a,label,[data-no-chrome]')) return
                togglePanel()
              }}
            >
              <div className="mx-auto max-w-2xl space-y-4">
                {/* 记忆栏（顺序：计时 → 循环 → 显隐 → 选择 → 清空） */}
                <div className="flex items-center gap-2">
                  <MemoTimer
                    running={memoRunning}
                    seconds={memoSeconds}
                    onToggle={() => setMemoRunning((r) => !r)}
                  />
                  <IconAction label="清空本页" onClick={resetPage}>
                    <IconReset className="h-4 w-4" />
                  </IconAction>
                  <IconAction
                    label={revealHidden ? '闭眼：隐藏答案' : '睁眼：显示答案'}
                    active={revealHidden}
                    onClick={() => setRevealHidden((v) => !v)}
                  >
                    {revealHidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </IconAction>
                  {maskConfig.mode === 'manual' && (
                    <>
                      <IconAction
                        label={selecting ? '完成选择' : '开始选择'}
                        active={selecting}
                        onClick={() =>
                          setSelecting((s) => {
                            const next = !s
                            // 点锁（完成选择）→ 自动开始计时
                            if (!next) setMemoRunning(true)
                            return next
                          })
                        }
                      >
                        {selecting ? <Lock className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
                      </IconAction>
                      {manualKeys.length > 0 && (
                        <IconAction label="清空选择" onClick={() => setManualKeys([])}>
                          <IconBroom className="h-4 w-4" />
                        </IconAction>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge>
                    已填 {stats.filled}/{stats.total}
                  </Badge>
                  <Badge className="bg-emerald-500/15 text-emerald-700">正确 {stats.correct}</Badge>
                  {stats.wrong > 0 && (
                    <Badge className="bg-rose-500/15 text-rose-700">错误 {stats.wrong}</Badge>
                  )}
                  <Badge>{stats.accuracy}% 正确率</Badge>
                </div>

                <div className="rounded-xl bg-secondary/40 p-3">
                  {selecting && maskConfig.mode === 'manual' && (
                    <p className="mb-3 rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary">
                      选择阶段：点按或横向滑动选词（再滑一次即取消），完成后点「完成选择」开始默写。
                    </p>
                  )}
                  <InlineDictation
                    paragraphs={pageParagraphs}
                    hidden={hidden}
                    values={localValues}
                    lang={docLang}
                    onChange={handleSlotChange}
                    selectable={maskConfig.mode === 'manual'}
                    selecting={selecting && maskConfig.mode === 'manual'}
                    onToggleSlot={handleToggleSlot}
                    reveal={revealHidden}
                    onInputFocus={() => {
                      // 手动暂停后光标进入输入框 → 自动继续计时
                      setMemoRunning(true)
                    }}
                  />
                </div>

                <Button variant="primary" className="w-full" onClick={() => setShowCompare((v) => !v)}>
                  <Eye className="h-4 w-4" /> {showCompare ? '收起对照' : '核验本页'}
                </Button>

                {showCompare && (
                  <div className="space-y-2 rounded-xl border border-border p-3">
                    <article className="space-y-3 text-[16px] leading-7">
                      {pageParagraphs.map((p, pi) => (
                        <p key={pi} className="whitespace-pre-wrap break-words">
                          {tokenize(p, docLang).map((tk, ti) => {
                            const k = slotKey(pi, ti)
                            if (!hidden.has(k)) return <span key={k}>{tk.t}</span>
                            const st = inlineState(tk.t, localValues[k] ?? '')
                            return (
                              <span
                                key={k}
                                className={cn(
                                  'rounded px-0.5',
                                  st === 'ok' && 'text-emerald-600',
                                  st === 'wrong' && 'memo-wrong',
                                  st === 'typing' && 'text-primary',
                                  st === 'empty' && 'text-muted-foreground/60 underline decoration-dotted',
                                )}
                              >
                                {tk.t}
                              </span>
                            )
                          })}
                        </p>
                      ))}
                    </article>
                    <p className="text-xs reader-muted">
                      绿色=写对 · 红色=写错 · 蓝色=写到一半 · 虚线下划线=未填
                    </p>
                  </div>
                )}

                <div className="rounded-xl border border-border p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-semibold">录音背诵</span>
                    {recording && (
                      <span className="font-mono text-xs text-rose-600 motion-safe:animate-pulse">
                        ● 录制中 {fmtDuration(recSeconds * 1000)}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {recPhase === 'starting' || recPhase === 'saving' ? (
                      <Button disabled aria-busy="true" size="sm" className="flex-1">
                        <LoaderCircle size={16} className="animate-spin" />
                        {recPhase === 'starting' ? '正在打开麦克风…' : '正在保存录音…'}
                      </Button>
                    ) : !recording ? (
                      <Button
                        variant="primary"
                        size="sm"
                        className="flex-1"
                        disabled={!isRecordingSupported()}
                        onClick={startRec}
                      >
                        <Mic className="h-4 w-4" /> {recs.length ? '继续录制' : '开始录音'}
                      </Button>
                    ) : (
                      <Button variant="accent" size="sm" className="flex-1" onClick={stopRec}>
                        <Square className="h-4 w-4" /> 结束并保存
                      </Button>
                    )}
                    {recording && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          recorderRef.current?.cancel()
                          recorderRef.current = null
                          setRecPhase('idle')
                        }}
                      >
                        取消
                      </Button>
                    )}
                  </div>
                  {!isRecordingSupported() && (
                    <p className="mt-2 text-xs reader-muted">
                      {(() => {
                        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
                        if (/Android/i.test(ua) && /Quark|UCBrowser|UCWEB|AliApp/i.test(ua)) {
                          return '夸克/UC 浏览器不支持录音，请用 Chrome / Edge / Safari 打开本页。'
                        }
                        return '当前浏览器不支持录音（可换 Chrome / Edge 试试）。'
                      })()}
                    </p>
                  )}
                  {recError && <p className="mt-2 text-xs text-rose-600">{recError}</p>}

                  {recs.length > 0 && (
                    <ul className="mt-3 space-y-2">
                      {recs.map((r) => (
                        <RecitationRow key={r.id} rec={r} onDelete={() => removeRec(r.id)} />
                      ))}
                    </ul>
                  )}
                  {recs.length === 0 && !recording && (
                    <p className="mt-2 text-xs reader-muted">
                      录下的音频保存在本机，并自动归档到「我的 → 背诵」，可回放、可删除、可继续录制。
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 全局遮罩：点击空白处清空所有弹窗（导航栏 / 设置面板 / 划线菜单），恢复纯阅读 */}
      {panelTab && !popup && mode === 'read' && (
        <div className="pointer-events-none fixed inset-0 z-40 bg-black/20" aria-hidden />
      )}
      {((panelTab !== null && mode !== 'read') || popup !== null) && (
        <div
          className="fixed inset-0 z-40 bg-black/30"
          {...{ [GESTURE_SHIELD_ATTR]: '' }}
          onPointerDown={(e) => {
            e.stopPropagation()
            e.preventDefault()
          }}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => {
            e.stopPropagation()
            e.preventDefault()
            swallowFollowingClick()
            closeAllOverlays()
          }}
          onPointerCancel={(e) => {
            e.stopPropagation()
            swallowFollowingClick()
            closeAllOverlays()
          }}
          onClick={(e) => {
            e.stopPropagation()
            closeAllOverlays()
          }}
          aria-hidden
        />
      )}

      {/* 综合控制中心：目录 / 笔记 / 进度 / 听书 / 设置 */}
      <ReaderControlCenter
        open={navOpen}
        tab={panelTab}
        onTabChange={(t) => setPanelTab(t)}
        onClose={closeAllOverlays}
        toc={{
          page,
          chapters: chapterItems,
          bookmarks,
          pageBookmark,
          paraPreview: (p) => paragraphs[p]?.slice(0, 24) ?? `第 ${page + 1} 页`,
          bookmarkBusy,
          onToggleBookmark: () => void toggleBookmark(),
          onJumpPage: (p) => { gotoPage(p); hideControls() },
          onRemoveBookmark: (id) => void deleteBookmark(id),
        }}
        notes={{
          annotations,
          onJump: (a) => {
            gotoPage(pageForPosition(pages, a, a.page))
            hideControls()
          },
          onDelete: (aid) => void deleteAnnotation(aid).then(loadAnnotations),
          onUpdateThought: (aid, thought) => void updateAnnotation(aid, { thought }).then(loadAnnotations),
        }}
        progress={{ page, pageCount: pages.length, onGoto: gotoPage, onFinish: hideControls }}
        listen={{
          speechSupported: isSpeechSupported(),
          listening,
          paused,
          onToggle: toggleListen,
          onStop: stopListen,
          speechRate,
          onSpeechRateChange: (r) => setSetting('speechRate', r),
          timerMin: speechTimerMin,
          onTimerChange: (m) => setSetting('speechTimerMin', m),
          stopAtEnd: speechStopAtEnd,
          onStopAtEndChange: (v) => setSetting('speechStopAtEnd', v),
          remainingSec,
        }}
        settings={{
          mode,
          onModeChange: (m) => {
            setMode(m)
            setSelecting(m === 'memo' && maskConfig.mode === 'manual')
            setMemoSeconds(0)
            setMemoRunning(false)
            setShowCompare(false)
          },
          prefs,
          onChange: setPrefs,
          memo: {
            config: maskConfig,
            onChange: (patch) => {
              setMaskConfig((c) => ({ ...c, ...patch }))
              if (patch.mode) setSelecting(patch.mode === 'manual')
              setShowCompare(false)
            },
            bilingual: isBilingual,
            onReshuffle: () => setSeed((s) => s + 1),
          },
        }}
      />

      {/* 笔记详情（点正文虚线标识弹出）：可编辑 / 删除 */}
      <NoteDetail
        ann={noteDetail}
        onClose={() => setNoteDetail(null)}
        onSave={(aid, thought) => {
          void updateAnnotation(aid, { thought }).then(() => {
            loadAnnotations()
            setNoteDetail(null)
            showToast('笔记已更新')
          })
        }}
        onDelete={(aid) => {
          void deleteAnnotation(aid).then(() => {
            loadAnnotations()
            setNoteDetail(null)
            showToast('笔记已删除')
          })
        }}
      />

      {/* 选区自绘高亮：只染色文字本体、不含行距 */}
      {popup &&
        mode === 'read' &&
        popup.rects.map((r, i) => (
          <div
            key={i}
            className="reader-sel-hl"
            style={{
              top: r.top + r.height * 0.14,
              left: r.left,
              width: r.width,
              height: r.height * 0.72,
            }}
            aria-hidden
          />
        ))}

      {popup && mode === 'read' && (
        <SelectionPopup
          rect={popup.rect}
          defaultStyle={lastStyleRef.current}
          defaultColor={lastColorRef.current}
          practiceText={popup.text}
          onListen={handleListenSelection}
          onCopy={handleCopySelection}
          onTranslate={() => void handleTranslateSelection()}
          onAnnotate={(s, c) => void handleAnnotate(s, c)}
          onThought={openThought}
          onFeedback={handleFeedback}
          onInteract={() => {
            holdPopupRef.current = true
          }}
        />
      )}

      <Dialog
        open={thoughtOpen}
        onClose={closeThought}
        title="写想法"
        footer={
          <>
            <Button variant="outline" className="flex-1" onClick={closeThought}>
              取消
            </Button>
            <Button className="flex-1" disabled={!thoughtText.trim()} onClick={() => void saveThought()}>
              保存
            </Button>
          </>
        }
      >
        <p className="mb-2 line-clamp-2 border-l-2 border-primary/50 pl-2 text-xs text-muted-foreground">
          {thoughtTargetRef.current?.text}
        </p>
        <textarea
          value={thoughtText}
          onChange={(e) => setThoughtText(e.target.value)}
          rows={4}
          aria-label="想法内容"
          autoFocus
          className="w-full rounded-lg bg-muted p-3 text-sm outline-none"
          placeholder="记下此刻的理解或疑问…（保存在本机，可在「笔记」里编辑）"
        />
      </Dialog>

      <Dialog open={searchOpen} onClose={() => setSearchOpen(false)} title="搜索全文">
        <div className="space-y-3">
          <input
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="输入关键词，搜索整本书"
            aria-label="搜索关键词"
            className="w-full rounded-lg bg-muted p-3 text-sm outline-none"
          />
          <div className="text-xs text-muted-foreground">
            {searchQuery.trim() ? `命中 ${searchHits.length} 处` : '输入关键词开始搜索'}
          </div>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {searchHits.map((hit, i) => (
              <button
                key={`${hit.page}-${hit.start}-${i}`}
                className="w-full rounded-lg bg-muted p-2 text-left text-xs"
                onClick={() => {
                  handlePageCommit(hit.page - 1)
                  setSearchOpen(false)
                }}
              >
                <div className="font-medium text-primary">第 {hit.page} 页</div>
                <div className="line-clamp-2">{hit.excerpt}</div>
              </button>
            ))}
            {searchQuery.trim() && searchHits.length === 0 && (
              <EmptyState icon={Search} title="未找到" description="换一个关键词试试。" />
            )}
          </div>
        </div>
      </Dialog>

      <Dialog
        open={translateOpen}
        onClose={() => setTranslateOpen(false)}
        title="翻译"
        footer={
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => void navigator.clipboard.writeText(translateResult)}
          >
            <Copy className="h-4 w-4" /> 复制译文
          </Button>
        }
      >
        <div className="space-y-2">
          <p className="mb-2 line-clamp-2 border-l-2 border-primary/50 pl-2 text-xs text-muted-foreground">
            {translateSource}
          </p>
          <div className="whitespace-pre-wrap text-sm leading-relaxed">{translateResult}</div>
          {translateAttribution && (
            <div className="text-[11px] text-muted-foreground">语料署名：{translateAttribution}</div>
          )}
          <p className="text-[11px] text-muted-foreground">
            译文来自本地语料精确匹配；查不到会如实提示，不用近似句冒充。
          </p>
        </div>
      </Dialog>

      {/* 单击英文单词弹出的查词窗。Portal 到 body，并挡住翻页手势。 */}
      {pop ? (
        <WordPopover
          raw={pop.raw}
          matched={popData?.matched ?? null}
          data={popData?.data ?? null}
          loading={popLoading}
          rect={pop.rect}
          onClose={() => setPop(null)}
          onDetail={goWordDetail}
        />
      ) : null}

      {layoutProgress !== null && (
        <div role="status" className="pointer-events-none fixed inset-x-0 top-16 z-[120] flex justify-center">
          <span className="flex items-center gap-2 rounded-full bg-card px-4 py-2 text-sm shadow-lg">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            正在排版 {layoutProgress}%
          </span>
        </div>
      )}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[60] flex justify-center px-6">
          <div className="rounded-full bg-foreground/90 px-4 py-2 text-center text-xs text-background shadow-soft">
            {toast}
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================ 录音条目 ============================ */
export function RecitationRow({ rec, onDelete }: { rec: Recitation; onDelete: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const mediaRef = useMediaAudio()
  useEffect(() => {
    const u = URL.createObjectURL(rec.blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [rec.blob])

  return (
    <li className="space-y-1.5 rounded-lg bg-secondary/50 p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium">{rec.title}</span>
        <button
          onClick={onDelete}
          className="shrink-0 text-muted-foreground hover:text-destructive"
          aria-label="删除录音"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {url && <audio aria-label={'回听' + rec.title} ref={mediaRef} controls preload="metadata" src={url} className="w-full" />}
    </li>
  )
}
