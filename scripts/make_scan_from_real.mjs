#!/usr/bin/env node
/** 从真实有文本层 PDF 截取一页画面，生成单页扫描版 PDF 用于 OCR 端到端验证 */
import puppeteer from 'puppeteer-core'
import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.no_proxy = '127.0.0.1,localhost,::1'
const BASE = 'http://127.0.0.1:4174'
const SRC = 'C:/Users/lagom/Downloads/1000 Basic English Words 1, All the Essential Words for Beginner Level Learners (wAudio CD) (Author Unknown) (z-library.sk, 1lib.sk, z-lib.sk).pdf'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserPath = existsSync(EDGE) ? EDGE : CHROME

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: true,
  userDataDir: join(tmpdir(), `tellshu-scan-maker-${Date.now()}`),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 900 })
  await page.goto(`${BASE}/import?tab=book`, { waitUntil: 'networkidle2', timeout: 60000 })
  const input = await page.$('input[type=file]')
  await input.uploadFile(SRC)
  await page.waitForFunction(() => location.pathname.startsWith('/pdf/'), { timeout: 120000 })
  await page.waitForSelector('canvas', { timeout: 60000 })
  await new Promise((r) => setTimeout(r, 2000))
  const canvas = await page.$('canvas')
  const jpeg = await canvas.screenshot({ type: 'jpeg', quality: 92 })
  writeFileSync('/tmp/real-page.jpg', jpeg)
  console.log('saved /tmp/real-page.jpg', jpeg.length, 'bytes')
} finally {
  await browser.close()
}
