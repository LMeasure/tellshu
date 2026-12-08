/**
 * 本地翻译语料查找（纯函数，不碰网络、不碰 DOM、不碰存储）。
 *
 * 硬约束：
 * - 只做**精确匹配**；查不到就返回 null / 标「未收录」，绝不模糊匹配近似句冒充译文。
 * - 语料里的译文来自真实公开双语语料，本模块不生成任何文字。
 */

/** 归一化后的查键：大小写 / 空白 / 首尾标点不影响精确匹配 */
export function normalizeTranslationKey(text: string): string {
  return text
    .toLocaleLowerCase()
    // 句内标点统一变空格：让 "Hello, world!" 与语料里的 "Hello world" 精确命中
    .replace(/[\s"'“”‘’«».,!?;:…、，。！？；：]+/gu, ' ')
    .trim()
}

/** 按句切分，供整段未命中时逐句查找 */
export function splitForLookup(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？\n])\s*/u)
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface LocalLookupResult {
  /** 由真实语料译文拼出的结果；未命中的句子用「未收录」占位，不臆造 */
  text: string
  hits: number
  total: number
  missing: string[]
}

/**
 * 先整段精确查；未命中则逐句精确查。
 * 一句都没命中时返回 null，调用方据此显示「本地语料未收录」。
 */
export function lookupLocalTranslation(
  text: string,
  dict: ReadonlyMap<string, string>,
): LocalLookupResult | null {
  const whole = normalizeTranslationKey(text)
  if (whole && dict.has(whole)) {
    return { text: dict.get(whole)!, hits: 1, total: 1, missing: [] }
  }

  const sentences = splitForLookup(text)
  if (sentences.length === 0) return null
  const parts: string[] = []
  const missing: string[] = []
  let hits = 0
  for (const sentence of sentences) {
    const key = normalizeTranslationKey(sentence)
    const found = key ? dict.get(key) : undefined
    if (found) {
      parts.push(found)
      hits += 1
    } else {
      parts.push(`[未收录] ${sentence}`)
      missing.push(sentence)
    }
  }
  if (hits === 0) return null
  return { text: parts.join(' '), hits, total: sentences.length, missing }
}

/** 本地语料未收录时的诚实提示（不显示空白，不编造） */
export const LOCAL_TRANSLATION_MISSING = '本地翻译语料未收录这句话'
