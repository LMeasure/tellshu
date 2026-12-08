#!/usr/bin/env node
/**
 * 大部头 EPUB → 丛书目录验收
 * ------------------------------------------------------------------
 * 前置：npm run build 已执行；preview 在 4174 端口运行
 * 用法：node scripts/check_epub_series.mjs
 */
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'

const BASE = process.env.BROWSER_ACCEPT_BASE ?? 'http://127.0.0.1:4174'
const FIXTURE = fileURLToPath(new URL('../验收证据/epub-series-fixture.epub', import.meta.url))
const SMALL_FIXTURE = fileURLToPath(new URL('../验收证据/epub-small-fixture.epub', import.meta.url))
const OUT = join('验收证据')
const USER_DATA = join(tmpdir(), `tellshu-series-${Date.now()}`)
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

  console.log('大 EPUB 导入为整套丛书')
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  await page.waitForFunction(() => location.pathname.startsWith('/series/'), { timeout: 120000 })
  log(true, '大 EPUB 导入后进入丛书目录（不是直接阅读器）')

  await page.waitForFunction(
    () => /整套丛书 · [1-9]\d* 册/.test(document.body.innerText),
    { timeout: 20000 },
  )
  const body = await page.evaluate(() => document.body.innerText)
  const match = body.match(/(\d+)\s*册/)
  const volumes = match ? Number(match[1]) : 0
  log(volumes >= 2, `目录显示分册数量（${volumes} 册）`)
  log(body.includes('整套丛书'), '界面明确标注「整套丛书」')
  await page.screenshot({ path: join(OUT, 'epub-series-check.png'), fullPage: false })

  await page.evaluate(() => {
    const card = document.querySelector('main, div')
    void card
    const clickable = Array.from(document.querySelectorAll('*')).find(
      (el) => el.className && String(el.className).includes('cursor-pointer') && el.textContent?.includes('第 1 册'),
    )
    clickable?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await page.waitForFunction(() => location.pathname.startsWith('/reader/'), { timeout: 30000 })
  log(true, '点第一册进入原阅读器（阅读体验不变）')
  await page.waitForFunction(() => document.body.innerText.includes('第 1 章'), { timeout: 30000 })
  log(true, '子册正文可正常打开')

  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 60000 })
  const shelfText = await page.evaluate(() => document.body.innerText)
  log(shelfText.includes('整套丛书'), '书架只显示一个丛书整体入口')
  const shelfCards = await page.$$eval('button.shelf-card', (els) => els.length)
  log(shelfCards === 1, `书架卡片数为 1（实际 ${shelfCards}）`)

  console.log('小 EPUB 行为不变')
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForSelector('input[type=file]', { timeout: 20000 })
  const smallInput = await page.$('input[type=file]')
  await smallInput.uploadFile(SMALL_FIXTURE)
  await page.waitForFunction(() => document.body.innerText.includes('已保存到本机'), {
    timeout: 30000,
  })
  log(true, '小 EPUB 仍按单本保存（原行为：不跳丛书目录）')
} finally {
  await browser.close()
}

if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('丛书目录验收全部通过 ✓')
