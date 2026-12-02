/**
 * 词库未命中时的在线翻译展示规则。
 * 只决定「要不要提供入口」和「怎么标注来源」。译文本身必须来自 /api/translate。
 */

import { DictRequestError } from '@/data/dictClient'

/** 百度 / LibreTranslate / 来源不明时的诚实标签。不明来源不写成某一家。 */
export function translateSourceLabel(provider: string | null | undefined): string {
  if (provider === 'baidu') return '百度翻译'
  if (provider === 'libretranslate') return 'LibreTranslate'
  return '在线翻译'
}

/**
 * 一个词：字母 / 汉字 / 数字，允许词内撇号和连字符（don't、well-known）。
 * 含空格的句子不在这里翻译（句子回退是另一件事）。
 */
const WORD_TOKEN = /^[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*$/u

export function dictionaryMissWord(raw: string): string | null {
  const word = raw.trim()
  if (word.length === 0 || word.length > 64) return null
  if (!WORD_TOKEN.test(word)) return null
  return word
}

/** 汉字为主就译到英文，否则译到中文。源语言交给上游 auto，不在本地猜译文。 */
export function inferTranslatePair(text: string): { source: 'auto'; target: 'en' | 'zh' } {
  const chars = [...text]
  let han = 0
  for (const ch of chars) {
    if (/\p{Script=Han}/u.test(ch)) han += 1
  }
  if (han > 0 && han * 2 >= chars.length) return { source: 'auto', target: 'en' }
  return { source: 'auto', target: 'zh' }
}

/** 503 / service_unavailable 才是「服务未接入」。其它失败不能说成未接入。 */
export function isTranslateUnavailable(error: unknown): boolean {
  if (error instanceof DictRequestError) {
    return error.status === 503 || error.code === 'service_unavailable'
  }
  if (error instanceof Error) {
    return /未配置|未接入|翻译服务不可用/.test(error.message)
  }
  return false
}
