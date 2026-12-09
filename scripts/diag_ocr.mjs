#!/usr/bin/env node
/** 诊断扫描版 PDF 自动 OCR 的真实结果（打印提示条全文，不写断言） */
import puppeteer from 'puppeteer-core'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'
const BASE = 'http://127.0.0.1:4174'
const FIXTURE = fileURLToPath(new URL('../验收证据/pdf-fixture-scan.pdf', import.meta.url))
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserPath = existsSync(EDGE) ? EDGE : CHROME

let failed = 0
const log = (ok, msg) => {
  if (ok) console.log('  ✓', msg)
  else { console.error('  ✗', msg); failed++ }
}

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: true,
  userDataDir: join(tmpdir(), `tellshu-ocr-diag-${Date.now()}`),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.error('[pageerror]', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[console.error]', m.text().slice(0, 200))
  })
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    if (req.url().includes('/api/ocr/')) req.abort('failed')
    else req.continue()
  })
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 60000 })
  await new Promise((r) => setTimeout(r, 3000))
  const text = await page.evaluate(() => document.body.innerText)
  log(text.includes('本地后端服务未连接'), '断网时提示「本地后端服务未连接」，不是 Failed to fetch')
  log(!text.includes('Failed to fetch'), '界面不暴露浏览器原始 fetch 报错')
  const retry = await page.$('button[aria-label="重新 OCR 识别"]')
  if (retry) {
    await retry.click()
    await new Promise((r) => setTimeout(r, 2000))
    const after = await page.evaluate(() => document.body.innerText)
    log(after.includes('本地后端服务未连接'), '重试失败仍给人话提示')
    log(Boolean(await page.$('button[aria-label="重新 OCR 识别"]')), '重试失败后入口保留，可再次尝试')
  }
} finally {
  await browser.close()
}
if (failed > 0) { console.error(`${failed} 项失败`); process.exit(1) }
console.log('OCR 断网提示验收全部通过 ✓')
