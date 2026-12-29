/**
 * 本地翻译语料查找单测（纯函数；有本地分片时再校验真实句对）
 * ------------------------------------------------------------------
 * 覆盖：归一化、整段精确命中、逐句命中与 [未收录] 标注、完全未命中返回 null、
 *       不做模糊匹配。真实分片不进 git，缺文件时跳过文件段，不编造句对。
 * 运行：npx tsx scripts/test_local_translation.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import {
  LOCAL_TRANSLATION_MISSING,
  lookupLocalTranslation,
  normalizeTranslationKey,
  splitForLookup,
} from '../src/domain/localTranslation'

let failed = 0
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    console.error('  ✗', msg)
    failed++
  }
}
function eq(actual: unknown, expected: unknown, msg: string) {
  assert(actual === expected, `${msg}（实际 ${String(actual)}，期望 ${String(expected)}）`)
}

console.log('本地翻译纯函数')
eq(normalizeTranslationKey('  Hello, WORLD!  '), 'hello world', '大小写与句内标点不影响查键')
eq(normalizeTranslationKey('A   baby\t is sleeping.'), 'a baby is sleeping', '空白合并')
eq(String(splitForLookup('First sentence. Second one!')), String(['First sentence.', 'Second one!']), '按句切分')

const dict = new Map<string, string>([
  ['hello world', '你好世界'],
  ['this is real data', '这是真实数据'],
])
const whole = lookupLocalTranslation('Hello, WORLD!', dict)
eq(whole?.text, '你好世界', '整段精确命中返回真实译文')
eq(whole?.hits, 1, '整段命中计数正确')

const partial = lookupLocalTranslation('This is real data. Something unknown.', dict)
eq(partial?.hits, 1, '逐句查只统计真实命中的句子')
eq(partial?.total, 2, '句子总数如实统计')
assert(partial?.text.includes('[未收录] Something unknown.'), '未命中句子显式标注，不编造译文')
eq(partial?.missing.length, 1, '未命中句子列表可回显')
eq(lookupLocalTranslation('Completely different words', dict), null, '一句未命中返回 null')
eq(lookupLocalTranslation('hello worlds', dict), null, '近似句不算命中')
eq(LOCAL_TRANSLATION_MISSING, '本地翻译语料未收录这句话', '未收录提示文案固定')

console.log('构建脚本约束')
const unScript = readFileSync('scripts/build_un_corpus_data.py', 'utf8')
assert(/else 200000\b/.test(unScript), 'UN 语料默认上限仍是 200000')
assert(unScript.includes("data' / 'translation' / 'v1'"), 'UN 脚本只写 data/translation/v1')
assert(!unScript.includes('linguabase'), 'UN 脚本不碰词库前缀')
const tatoebaScript = readFileSync('scripts/build_translation_data.py', 'utf8')
assert(tatoebaScript.includes('data/translation/v1'), 'Tatoeba 脚本默认输出翻译分片目录')
assert(!tatoebaScript.includes('linguabase'), 'Tatoeba 脚本不碰词库前缀')

console.log('真实语料文件')
const shardPath = 'data/translation/v1/a.json'
if (!existsSync(shardPath)) {
  console.log('  – 跳过：本地没有 data/translation/v1/a.json（分片不进 git；文件在时才校验真实句对）')
} else {
  const rows = JSON.parse(readFileSync(shardPath, 'utf8')) as string[][]
  assert(rows.length > 100, `a 分片含 ${rows.length} 条真实句对`)
  assert(rows.every((r) => r.length >= 2 && r[0] && r[1]), '每条记录都有英文与译文')
  assert(rows.every((r) => (r[2] ?? '').length > 0), '每条记录保留来源署名')
  assert(
    rows.some((r) => r[2].includes('tatoeba.org')) && rows.some((r) => r[2].includes('UN Corpus')),
    'Tatoeba 与联合国语料的署名同时保留',
  )

  const real = new Map(rows.map((r) => [r[0], r[1]]))
  const first = rows[0]!
  const hit = lookupLocalTranslation(first[0], real)
  eq(hit?.text, first[1], '真实语料句子命中返回原始译文')

  const manifestPath = 'data/translation/v1/manifest.json'
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      pairs?: number
      un_pairs?: number
      license?: string
      citation?: string
    }
    eq(manifest.pairs, 230150, '清单句对数与已构建表一致')
    eq(manifest.un_pairs, 200000, '联合国语料保持 200000 对上限')
    assert(String(manifest.license).includes('CC BY 2.0 FR'), '清单保留 Tatoeba CC BY 2.0 FR')
    assert(String(manifest.citation).includes('LREC 2016'), '清单保留 UN Parallel Corpus / LREC 2016 引用')
  }
}

if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('本地翻译语料单测全部通过 ✓')
