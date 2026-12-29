import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { prefetchLookupData } from '@/data/prefetchLookup'
import { AppShell } from '@/components/layout/AppShell'
import { useAppStore } from '@/store/useAppStore'
import { StartLogin } from '@/pages/StartLogin'
import { Diagnosis } from '@/pages/Diagnosis'
import { Home } from '@/pages/Home'
import { Search } from '@/pages/Search'
import { LearningPath } from '@/pages/LearningPath'
import { LearningFlow } from '@/pages/LearningFlow'
import { ChallengeScreen } from '@/pages/ChallengeScreen'
import { PracticeResult } from '@/pages/PracticeResult'
import { Discover } from '@/pages/Discover'
import { CourseDetail } from '@/pages/CourseDetail'
import { Review } from '@/pages/Review'
import { Spelling } from '@/pages/Spelling'
import { SpellingResult } from '@/pages/SpellingResult'
import { Profile } from '@/pages/Profile'
import { Settings } from '@/pages/Settings'
import { Import } from '@/pages/Import'
import { Reader } from '@/pages/Reader'
import { PdfReader } from '@/pages/PdfReader'
import { SeriesDetail } from '@/pages/SeriesDetail'
import { Collections } from '@/pages/Collections'
import { CollectionDetail } from '@/pages/CollectionDetail'
import { Recitations } from '@/pages/Recitations'
import { WordBank } from '@/pages/WordBank'
import { WordDetail } from '@/pages/WordDetail'
import { DictIngest } from '@/pages/DictIngest'

const ClassicDetails = lazy(() => import('@/components/discover/ClassicGuide'))

// 系统和网页播放器都不可用时，保留本次英文合成结果供用户主动下载。
function SpeechRecovery() {
  const [url, setUrl] = useState('')
  const location = useLocation()
  useEffect(() => {
    const show = (event: Event) => {
      const blob = (event as CustomEvent).detail
      if (blob instanceof Blob) setUrl(URL.createObjectURL(blob))
    }
    window.addEventListener('reader-audio-unavailable', show)
    return () => window.removeEventListener('reader-audio-unavailable', show)
  }, [])
  useEffect(() => { setUrl('') }, [location.key])
  useEffect(() => {
    if (!url) return
    const timer = window.setTimeout(() => setUrl(''), 60000)
    return () => { window.clearTimeout(timer); URL.revokeObjectURL(url) }
  }, [url])
  if (!url) return null
  return <aside role="status" className="fixed inset-x-3 top-12 z-[150] mx-auto flex max-w-md items-center gap-3 rounded-xl bg-card p-3 text-sm shadow-lg">
    <span>浏览器无法播放英文语音</span>
    <a className="ml-auto shrink-0 text-primary underline" href={url} download="shushu-english.wav">下载语音</a>
    <button type="button" className="shrink-0 p-2" onClick={() => setUrl('')}>关闭</button>
  </aside>
}

export default function App() {
  const darkMode = useAppStore((s) => s.settings.darkMode)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
  }, [darkMode])

  // 首屏画完后预热切片清单和单词分片清单。不预取整份 search-index.json。
  useEffect(() => {
    prefetchLookupData()
  }, [])

  return (
    <>
    <SpeechRecovery />
    <Routes>
      {/* 前置门：启动 / 登录（Phase 0 mock 游客） */}
      <Route path="/start" element={<StartLogin />} />
      <Route path="/diagnosis" element={<Diagnosis />} />

      {/* 主 App：带外壳的 4 个 Tab + 子页 */}
      <Route
        path="/"
        element={
          <AppShell>
            <Home />
          </AppShell>
        }
      />
      <Route
        path="/search"
        element={
          /* /search 自身就是搜索页：不挂全局搜索停靠，避免同功能重复 */
          <AppShell showGlobalSearch={false}>
            <Search />
          </AppShell>
        }
      />
      <Route
        path="/path"
        element={
          <AppShell>
            <LearningPath />
          </AppShell>
        }
      />
      <Route
        path="/learn"
        element={
          /* 单词学习页：底部不挂全局搜索（用户 2026-10-31 定稿），
             只影响本页 —— /search 与其它页面的全局搜索照旧 */
          <AppShell showGlobalSearch={false}>
            <LearningFlow />
          </AppShell>
        }
      />
      <Route
        path="/challenge"
        element={
          <AppShell>
            <ChallengeScreen />
          </AppShell>
        }
      />
      <Route
        path="/result"
        element={
          <AppShell>
            <PracticeResult />
          </AppShell>
        }
      />
      <Route
        path="/discover"
        element={
          <AppShell>
            <Discover />
          </AppShell>
        }
      />
      <Route
        path="/discover/classics/:id"
        element={
            <Suspense fallback={<p role="status" className="p-6">正在打开书籍详情…</p>}>
              <ClassicDetails />
            </Suspense>
        }
      />
      <Route
        path="/course/:id"
        element={
          <AppShell>
            <CourseDetail />
          </AppShell>
        }
      />
      <Route
        path="/review"
        element={
          <AppShell>
            <Review />
          </AppShell>
        }
      />
      {/* 单词默写：练习页与结果页（2026-10-21，方案 V3.2 §7）。
          结果页是独立路由，不复用占位的 /result */}
      <Route
        path="/spelling"
        element={
          <AppShell>
            <Spelling />
          </AppShell>
        }
      />
      <Route
        path="/spelling-result"
        element={
          <AppShell>
            <SpellingResult />
          </AppShell>
        }
      />
      <Route
        path="/profile"
        element={
          <AppShell>
            <Profile />
          </AppShell>
        }
      />
      <Route
        path="/collections"
        element={
          <AppShell>
            <Collections />
          </AppShell>
        }
      />
      <Route
        path="/collection/:id"
        element={
          <AppShell>
            <CollectionDetail />
          </AppShell>
        }
      />
      <Route
        path="/settings"
        element={
          <AppShell>
            <Settings />
          </AppShell>
        }
      />
      <Route
        path="/import"
        element={
          <AppShell>
            <Import />
          </AppShell>
        }
      />
      {/* 阅读器：全屏沉浸（2026-10-07 起不再套 AppShell —— 沉浸式阅读没有底部 Tab） */}
      <Route path="/reader/:id" element={<Reader />} />
      {/* PDF 原件只读阅读器：全屏沉浸，划线/笔记/译文另存，不写回原件 */}
      <Route path="/pdf/:id" element={<PdfReader />} />
      {/* 丛书二级目录：大部头 EPUB 拆册后在书架仍是一个整体入口 */}
      <Route path="/series/:id" element={<SeriesDetail />} />
      <Route
        path="/recitations"
        element={
          <AppShell>
            <Recitations />
          </AppShell>
        }
      />

      {/* 单词详情页：自带青绿渐变吸顶头，不用 AppShell 的顶部搜索栏 */}
      <Route path="/word/:word" element={<WordDetail />} />

      {/* 全量词库：主题（一级）+ 难度（二级） */}
      <Route
        path="/bank/:kind/:key"
        element={
          <AppShell>
            <WordBank />
          </AppShell>
        }
      />

      {/* 词典扫描库：功能 B 的权限入口（管理员口令在页内解锁） */}
      <Route
        path="/dict-ingest"
        element={
          <AppShell>
            <DictIngest />
          </AppShell>
        }
      />

      <Route path="*" element={<Navigate to="/start" replace />} />
    </Routes>
    </>
  )
}
