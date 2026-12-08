#!/usr/bin/env node
/**
 * PDF 只读标注链 · 真实浏览器验收（Edge + puppeteer-core，隔离 profile）
 * ------------------------------------------------------------------
 * 前置：npm run build 已执行；npm run preview -- --port 4174 --strictPort 正在跑
 * 用法：node scripts/check_pdf_browser.mjs
 *
 * 覆盖：真实 PDF 导入 → pdf.js worker 渲染 → 文本层可选中 → 搜索命中跳页 →
 *       划线持久化 → 刷新后标注仍在。
 * 明确未覆盖：真实移动设备 / 跨内核矩阵 / 扫描版无文本层 PDF 的 OCR 回退。
 */
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'

const BASE = process.env.BROWSER_ACCEPT_BASE ?? 'http://127.0.0.1:4174'
const FIXTURE = fileURLToPath(new URL('../验收证据/pdf-fixture.pdf', import.meta.url))
const SCAN_FIXTURE = fileURLToPath(new URL('../验收证据/pdf-fixture-scan.pdf', import.meta.url))
const OUT = join('验收证据')
const USER_DATA = join(tmpdir(), `tellshu-pdf-${Date.now()}`)
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserPath = existsSync(EDGE) ? EDGE : CHROME

mkdirSync(OUT, { recursive: true })
let failed = 0
const log = (ok, msg) => {
  if (ok) console.log('  ✓', msg)
  else {
    console.error('  ✗', msg)
    failed++
  }
}

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: true,
  userDataDir: USER_DATA,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 420, height: 860 })
  page.on('pageerror', (e) => console.error('  [pageerror]', e.message))

  console.log('PDF 导入与渲染')
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  log(Boolean(input), '导入页存在文件上传入口')
  await input.uploadFile(FIXTURE)
  try {
    await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 30000 })
  } catch (err) {
    const text = await page.evaluate(() => document.body.innerText)
    console.error('  [诊断] 导入页当前文本：', text.slice(0, 800))
    throw err
  }
  log(true, 'PDF 导入后跳到独立只读阅读页')
  await page.waitForSelector('[data-pdf-span]', { timeout: 60000 })
  const spanCount = await page.$$eval('[data-pdf-span]', (els) => els.length)
  log(spanCount > 0, `pdf.js worker 提取出文本层（${spanCount} 个片段）`)
  const canvasOk = await page.$$eval('canvas', (els) =>
    els.some((c) => c.width > 100 && c.height > 100),
  )
  log(canvasOk, '原页已绘制到 canvas（尺寸非 0）')
  const pageText = await page.evaluate(() => document.body.innerText)
  log(pageText.includes('原件只读'), '界面如实标注「原件只读」')

  console.log('搜索与跳页')
  await page.click('[aria-label="搜索 PDF 内容"]')
  await page.waitForSelector('input[aria-label="搜索本 PDF 的关键词"]')
  await page.type('input[aria-label="搜索本 PDF 的关键词"]', 'Second')
  await page.waitForFunction(() => document.body.innerText.includes('共 1 处命中'), { timeout: 20000 })
  log(true, '跨页搜索命中真实文本')
  await page.click('button[aria-label^="跳到第 2 页"]')
  await page.waitForFunction(() => document.body.innerText.includes('2 / 2'), { timeout: 20000 })
  log(true, '点击命中跳到第 2 页')

  console.log('选区划线与持久化')
  await page.evaluate(() => {
    const span = document.querySelector('[data-pdf-span]')
    const walker = span ? document.createTreeWalker(span, NodeFilter.SHOW_TEXT) : null
    const node = walker?.nextNode()
    if (!node) return
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(5, node.textContent.length))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const wrap = span.closest('[style*="overflow"]') ?? span.parentElement.parentElement
    wrap.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await page.waitForSelector('button[aria-label="用黄色划线"]', { timeout: 10000 })
  log(true, '选中原文后浮出划线工具条')
  await page.click('button[aria-label="用黄色划线"]')
  await page.waitForSelector('button[aria-label="查看这条划线笔记"]', { timeout: 10000 })
  log(true, '划线作为独立标注层写入并渲染')

  await page.reload({ waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForSelector('button[aria-label="查看这条划线笔记"]', { timeout: 60000 })
  log(true, '刷新后划线仍在（已持久化，不依赖内存）')
  await page.screenshot({ path: join(OUT, 'pdf-browser-check.png'), fullPage: false })

  console.log('本地翻译查找')
  const manifestOk = await page.evaluate(async () => {
    const r = await fetch('/data/translation/v1/manifest.json')
    if (!r.ok) return false
    const j = await r.json()
    return typeof j.pairs === 'number' && j.pairs > 30000
  })
  log(manifestOk, '本地翻译语料清单可由前端加载')
  await page.evaluate(() => {
    const span = document.querySelector('[data-pdf-span]')
    const walker = span ? document.createTreeWalker(span, NodeFilter.SHOW_TEXT) : null
    const node = walker?.nextNode()
    if (!node) return
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(5, node.textContent.length))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const wrap = span.parentElement.parentElement
    wrap.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await page.waitForSelector('button[aria-label="翻译选中内容"]', { timeout: 10000 })
  await page.click('button[aria-label="翻译选中内容"]')
  await page.waitForFunction(
    () => /未收录|语料署名|共 \d+ 条译文/.test(document.body.innerText),
    { timeout: 30000 },
  )
  log(true, '翻译给出真实语料结果或未收录提示，未编造译文')

  console.log('自动 OCR 与精简交互')
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const scanInput = await page.$('input[type=file]')
  await scanInput.uploadFile(SCAN_FIXTURE)
  await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 60000 })
  await page.waitForFunction(
    () => /自动 OCR|未接入|未连接|无可提取文本/.test(document.body.innerText),
    { timeout: 60000 },
  )
  log(true, '扫描版 PDF 导入时自动 OCR，结果或失败原因如实显示')
  log(
    (await page.$('button[aria-label="OCR 识别扫描版 PDF"]')) === null,
    '阅读页不再有 OCR 工具栏按钮',
  )
  log(
    (await page.$('button[aria-label="重新 OCR 识别"]')) !== null,
    '失败时只在提示条保留文字重试入口',
  )

  console.log('书架')
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForFunction(() => document.body.innerText.includes('pdf-fixture'), {
    timeout: 20000,
  })
  log(true, 'PDF 已出现在首页书架')
  await page.screenshot({ path: join(OUT, 'pdf-bookshelf-check.png'), fullPage: false })
  await page.evaluate(() => {
    const card = Array.from(document.querySelectorAll('button.shelf-card')).find((b) =>
      b.textContent?.includes('pdf-fixture'),
    )
    card?.click()
  })
  await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 20000 })
  log(true, '点击书架 PDF 卡片进入只读阅读页')

  console.log('')
  if (failed > 0) {
    console.error(`${failed} 项失败`)
    process.exitCode = 1
  } else {
    console.log('PDF 浏览器验收全部通过 ✓')
  }
} finally {
  await browser.close()
}
