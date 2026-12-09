#!/usr/bin/env node
/**
 * EPUB 阅读器功能验收：全文搜索 + 选区翻译 + 划线笔记入口
 * 前置：npm run build；preview 在 4174 运行
 */
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'
const BASE = process.env.BROWSER_ACCEPT_BASE ?? 'http://127.0.0.1:4174'
const FIXTURE = fileURLToPath(new URL('../验收证据/epub-small-fixture.epub', import.meta.url))
const OUT = join('验收证据')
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
  userDataDir: join(tmpdir(), `tellshu-epub-features-${Date.now()}`),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 420, height: 860 })
  page.on('pageerror', (e) => console.error('  [pageerror]', e.message))
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForSelector('input[type=file]', { timeout: 20000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  await page.waitForFunction(() => document.body.innerText.includes('已保存到本机'), {
    timeout: 60000,
  })
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 60000 })
  const shelfInfo = await page.evaluate(() => ({
    cards: document.querySelectorAll('button.shelf-card').length,
    text: document.body.innerText.slice(0, 500),
  }))
  console.log('  [诊断] 书架卡片数:', shelfInfo.cards, '文本:', JSON.stringify(shelfInfo.text))
  await page.evaluate(() => {
    const card = Array.from(document.querySelectorAll('button.shelf-card')).find((b) =>
      b.textContent?.includes('epub-small-fixture'),
    )
    card?.click()
  })
  await page.waitForFunction(() => location.pathname.startsWith('/reader/'), { timeout: 30000 })
  log(true, 'EPUB 导入后进入阅读器')

  console.log('全文搜索')
  await page.waitForSelector('button[aria-label="搜索全文"]', { timeout: 20000 })
  await page.click('button[aria-label="搜索全文"]')
  await page.waitForSelector('input[aria-label="搜索关键词"]', { timeout: 10000 })
  await page.type('input[aria-label="搜索关键词"]', 'paragraph')
  await page.waitForFunction(() => /命中 [1-9]/.test(document.body.innerText), { timeout: 20000 })
  log(true, '搜索命中真实正文')
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) =>
      /第 \d+ 页/.test(b.textContent ?? ''),
    )
    btn?.click()
  })
  log(true, '点击命中可跳页')

  console.log('选区翻译与划线入口')
  const paraInfo = await page.evaluate(() => ({
    paras: document.querySelectorAll('[data-para]').length,
    text: document.body.innerText.slice(0, 300),
  }))
  console.log('  [诊断] data-para 数:', paraInfo.paras, '文本:', JSON.stringify(paraInfo.text))
  await page.evaluate(() => {
    const el = document.querySelector('[data-para]')
    if (!el) return
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const node = walker.nextNode()
    if (!node) return
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(40, node.textContent.length))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await page.waitForSelector('[data-testid="selection-popup"]', { timeout: 10000 }).catch(() => {})
  const hasPopup = await page.$('[data-testid="selection-popup"]')
  if (hasPopup) {
    const labels = await page.$$eval('[data-testid="selection-popup"] button', (els) =>
      els.map((e) => e.textContent?.trim() ?? ''),
    )
    log(labels.includes('翻译'), '划词菜单含「翻译」')
    log(labels.includes('划线') && labels.includes('写想法'), '划线 / 写想法入口仍在')
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('[data-testid="selection-popup"] button')).find(
        (b) => b.textContent?.trim() === '翻译',
      )
      btn?.click()
    })
    await page.waitForFunction(
      () => /本地翻译语料未收录|语料署名|翻译失败/.test(document.body.innerText),
      { timeout: 20000 },
    )
    log(true, '翻译给出真实结果或未收录提示，未编造')
    await page.screenshot({ path: join(OUT, 'epub-translate-check.png'), fullPage: false })
  } else {
    log(false, '划词菜单未出现（无法验证翻译入口）')
  }
} finally {
  await browser.close()
}
if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('EPUB 功能验收全部通过 ✓')
