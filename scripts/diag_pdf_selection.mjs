#!/usr/bin/env node
/** 真实鼠标拖拽复现 PDF 文本选中（区分「程序化选区能选中」与「真实拖选不了」） */
import puppeteer from 'puppeteer-core'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'
const BASE = 'http://127.0.0.1:4174'
const FIXTURE = process.env.PDF_FIXTURE ?? fileURLToPath(new URL('../验收证据/pdf-fixture.pdf', import.meta.url))
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserPath = existsSync(EDGE) ? EDGE : CHROME

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: true,
  userDataDir: join(tmpdir(), `tellshu-sel-${Date.now()}`),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 900, height: 900 })
  page.on('pageerror', (e) => console.error('[pageerror]', e.message))
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 60000 })
  await page.waitForSelector('[data-pdf-span]', { timeout: 60000 })
  const targetPage = Number(process.env.PDF_PAGE ?? 1)
  for (let i = 1; i < targetPage; i += 1) {
    await page.click('button[aria-label="下一页"]')
    await new Promise((r) => setTimeout(r, 300))
  }
  await new Promise((r) => setTimeout(r, 1000))

  const info = await page.evaluate(() => {
    const span = document.querySelector('[data-pdf-span]')
    const r = span?.getBoundingClientRect()
    const cs = span ? getComputedStyle(span) : null
    return {
      box: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
      text: span?.textContent,
      userSelect: cs?.userSelect,
      pointerEvents: cs?.pointerEvents,
    }
  })
  console.log('[诊断] span:', JSON.stringify(info))

  if (info.box) {
    const { x, y, w, h } = info.box
    await page.mouse.move(x + 2, y + h / 2)
    await page.mouse.down()
    await page.mouse.move(x + Math.max(w - 2, 20), y + h / 2, { steps: 12 })
    await page.mouse.up()
    await new Promise((r) => setTimeout(r, 300))
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
    console.log('[诊断] 真实拖拽选中:', JSON.stringify(selected))
    const toolbar = await page.$('button[aria-label="用黄色划线"]')
    console.log('[诊断] 划线工具条出现:', Boolean(toolbar))
  }
} finally {
  await browser.close()
}
