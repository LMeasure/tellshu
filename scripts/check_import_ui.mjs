#!/usr/bin/env node
/** 导入页静默处理验收：无弱提示、OCR 不刷进度、状态不重复 */
import puppeteer from 'puppeteer-core'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.no_proxy = '127.0.0.1,localhost,::1'
process.env.NO_PROXY = '127.0.0.1,localhost,::1'
const BASE = process.env.BROWSER_ACCEPT_BASE ?? 'http://127.0.0.1:4174'
const FIXTURE = fileURLToPath(new URL('../验收证据/pdf-fixture-scan.pdf', import.meta.url))
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserPath = existsSync(EDGE) ? EDGE : CHROME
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
  userDataDir: join(tmpdir(), `tellshu-import-ui-${Date.now()}`),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 420, height: 860 })
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const initial = await page.evaluate(() => document.body.innerText)
  log(!initial.includes('弱提示'), '导入页不再显示弱提示')

  const input = await page.$('input[type=file]')
  await input.uploadFile(FIXTURE)
  let sawOcrProgress = false
  let duplicateStatus = false
  for (let i = 0; i < 30; i += 1) {
    const t = await page.evaluate(() => document.body.innerText)
    if (t.includes('自动 OCR：')) sawOcrProgress = true
    const lines = t.split('\n').filter((l) => l.includes('正在提取第'))
    if (lines.length > 1) duplicateStatus = true
    if (await page.evaluate(() => location.pathname.startsWith('/pdf/'))) break
    await new Promise((r) => setTimeout(r, 100))
  }
  log(!sawOcrProgress, 'OCR 过程静默，不刷进度文字')
  log(!duplicateStatus, '状态只显示一行，不再重复')
} finally {
  await browser.close()
}
if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('导入页静默处理验收全部通过 ✓')
