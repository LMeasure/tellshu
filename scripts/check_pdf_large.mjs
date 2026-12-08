#!/usr/bin/env node
/**
 * 大部头 PDF 阅读页内存回归（600 页夹具，验证不再预取所有页）
 * ------------------------------------------------------------------
 * 前置：npm run build 已执行；preview 在 4174 端口运行
 * 用法：node scripts/check_pdf_large.mjs
 */
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'

const BASE = process.env.BROWSER_ACCEPT_BASE ?? 'http://127.0.0.1:4174'
const FIXTURE = process.env.PDF_LARGE_FIXTURE ?? fileURLToPath(new URL('../验收证据/pdf-fixture-large.pdf', import.meta.url))
const EXPECTED_PAGES = Number(process.env.PDF_LARGE_PAGES ?? 600)
const OUT = join('验收证据')
const USER_DATA = join(tmpdir(), `tellshu-pdf-large-${Date.now()}`)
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

const heap = (page) =>
  page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0))

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 420, height: 860 })
  page.on('pageerror', (e) => console.error('  [pageerror]', e.message))

  console.log(`${EXPECTED_PAGES} 页 PDF 导入与打开`)
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  try {
    await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 90000 })
  } catch (err) {
    const t = await page.evaluate(() => document.body.innerText)
    console.error('  [诊断] 导入页当前文本：', t.slice(0, 1200))
    throw err
  }
  await page.waitForSelector('[data-pdf-span]', { timeout: 120000 })
  log(true, `${EXPECTED_PAGES} 页 PDF 导入后成功打开阅读页`)

  const body = await page.evaluate(() => document.body.innerText)
  log(body.includes(`${EXPECTED_PAGES} 页`), `页数如实显示为 ${EXPECTED_PAGES}`)
  const canvases = await page.$$eval('canvas', (els) => els.length)
  log(canvases <= 3, `只挂载当前页的 canvas（实际 ${canvases} 个）`)

  const before = await heap(page)
  log(before > 0 && before < 300 * 1024 * 1024, `打开后 JS 堆 ${(before / 1048576).toFixed(1)} MB < 300 MB`)

  const flips = Math.min(20, EXPECTED_PAGES - 1)
  console.log(`连续翻页 ${flips} 页`)
  for (let i = 0; i < flips; i += 1) {
    await page.click('button[aria-label="下一页"]')
    try {
      await page.waitForFunction(
        ({ expected, total }) => document.body.innerText.includes(`${expected} / ${total}`),
        { timeout: 15000 },
        { expected: i + 2, total: EXPECTED_PAGES },
      )
    } catch (err) {
      const t = await page.evaluate(() => document.body.innerText)
      console.error(`  [诊断] 第 ${i + 1} 次翻页后文本：`, t.slice(0, 500))
      throw err
    }
  }
  const after = await heap(page)
  log(after > 0 && after < 300 * 1024 * 1024, `翻页后 JS 堆 ${(after / 1048576).toFixed(1)} MB < 300 MB`)
  log(after - before < 150 * 1024 * 1024, `${flips} 次翻页堆增长 ${((after - before) / 1048576).toFixed(1)} MB < 150 MB`)
  await page.screenshot({ path: join(OUT, 'pdf-large-check.png'), fullPage: false })
  log(true, '大部头 PDF 可连续翻页，未出现 Out of Memory')
} finally {
  await browser.close()
}

if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('大部头 PDF 内存回归全部通过 ✓')
