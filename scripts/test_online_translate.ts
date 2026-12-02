/**
 * 词库未命中时的在线翻译入口。
 * 译文只能来自 /api/translate 的返回；这里检查展示规则和「不写回词库」。
 * 运行：npx tsx scripts/test_online_translate.ts
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DictRequestError } from '../src/data/dictClient'
import {
  dictionaryMissWord,
  inferTranslatePair,
  isTranslateUnavailable,
  translateSourceLabel,
} from '../src/lib/onlineTranslate'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BAIDU_NEEDLE = 'BAIDU_TRANSLATE_ENDPOINT'

let failed = 0
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    console.error('  ✗', msg)
    failed++
  }
}

function src(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8')
}

function main(): void {
  console.log('[标注] 来源标签只写真实上游')
  assert(translateSourceLabel('baidu') === '百度翻译', 'baidu → 百度翻译')
  assert(translateSourceLabel('libretranslate') === 'LibreTranslate', 'libretranslate → LibreTranslate')
  assert(translateSourceLabel(undefined) === '在线翻译', '没有 provider 时不冒充某一家')
  assert(translateSourceLabel('other') === '在线翻译', '未知上游不写成百度或 LibreTranslate')

  console.log('[范围] 只对单个词提供入口，句子不在这里翻译')
  assert(dictionaryMissWord('  apple ') === 'apple', '英文单词')
  assert(dictionaryMissWord('苹果') === '苹果', '中文词')
  assert(dictionaryMissWord("don't") === "don't", '词内撇号')
  assert(dictionaryMissWord('well-known') === 'well-known', '词内连字符')
  assert(dictionaryMissWord('hello world') === null, '句子留给以后的句子回退')
  assert(dictionaryMissWord('') === null, '空串不是词')
  assert(dictionaryMissWord('   ') === null, '空白不是词')
  assert(dictionaryMissWord('a'.repeat(65)) === null, '过长不发')

  console.log('[方向] 只选目标语言，不编造译文')
  assert(inferTranslatePair('apple').target === 'zh', '英文词译向中文')
  assert(inferTranslatePair('苹果').target === 'en', '中文词译向英文')
  assert(inferTranslatePair('apple').source === 'auto', '源语言交给上游检测')

  console.log('[错误] 503 才是未接入，上游失败不是未接入')
  assert(
    isTranslateUnavailable(new DictRequestError('未配置翻译服务', 503, 'service_unavailable')),
    '503 视为服务未接入',
  )
  assert(
    !isTranslateUnavailable(new DictRequestError('百度翻译失败（54001）：Invalid Sign', 502, 'upstream_error')),
    '502 不是未接入',
  )
  assert(!isTranslateUnavailable(new Error('Failed to fetch')), '断网不是未接入，也不要当成译文')

  console.log('[界面] 真正的词库未命中才挂上在线翻译，并且不写回词库')
  const widget = src('src/components/word/OnlineWordTranslation.tsx')
  assert(widget.includes('translateText'), '组件只调用既有 translateText')
  assert(widget.includes('百度翻译') === false, '具体厂商标签在 translateSourceLabel，组件不写死一家')
  assert(widget.includes('translateSourceLabel'), '用统一标签函数')
  assert(widget.includes('服务未接入'), '未接入有单独文案')
  assert(widget.includes('在线翻译失败'), '失败有单独文案')
  assert(widget.includes('不是词库释义'), '成功结果标明不是词库释义')
  assert(!widget.includes('addToVocab'), '不把在线译文写入生词本')
  assert(!widget.includes('saveReading'), '不把在线译文存成素材')
  assert(!widget.includes('linguabase'), '不写入 linguabase')
  assert(!widget.includes("from 'dexie'") && !widget.includes('from "dexie"'), '不碰本地词库')

  const label = src('src/lib/onlineTranslate.ts')
  assert(label.includes('百度翻译'), '标签包含百度翻译')
  assert(label.includes('LibreTranslate'), '标签包含 LibreTranslate')
  assert(label.includes('在线翻译'), '未知来源标成在线翻译')

  const reader = src('src/pages/Reader.tsx')
  const readerMiss = reader.indexOf('该词未收录进词库')
  assert(readerMiss > 0 && reader.slice(readerMiss, readerMiss + 400).includes('<OnlineWordTranslation'), '阅读器单词卡未收录处提供在线翻译')

  const detail = src('src/pages/WordDetail.tsx')
  const detailMiss = detail.indexOf('title="该词暂未收录"')
  assert(detailMiss > 0 && detail.slice(detailMiss, detailMiss + 500).includes('<OnlineWordTranslation'), '单词详情未收录处提供在线翻译')

  const search = src('src/pages/Search.tsx')
  const searchMiss = search.indexOf('title="该词暂未收录"')
  assert(searchMiss > 0 && search.slice(searchMiss, searchMiss + 600).includes('<OnlineWordTranslation'), '搜索页该词暂未收录处提供在线翻译')

  const dock = src('src/components/layout/SearchDock.tsx')
  const dockMiss = dock.indexOf('该词暂未收录\n')
  assert(
    dockMiss > 0 && dock.slice(dockMiss, dockMiss + 250).includes('<OnlineWordTranslation'),
    '全局搜索未收录处提供在线翻译',
  )

  const pop = src('src/components/word/WordPopover.tsx')
  assert(pop.includes('词库未收录'), '弹窗仍如实说明未收录')
  assert(pop.includes('data === null') && pop.includes('<OnlineWordTranslation'), '只有查词落空才提供在线翻译')
  assert(pop.includes('disabled={!target}'), '没有词条时「查看详情」仍然不可用')

  const importer = src('src/pages/Import.tsx')
  assert(importer.includes('translateText'), '导入页仍走同一个翻译接口')
  assert(importer.includes('translateSourceLabel'), '导入页标明上游')
  assert(importer.includes("translateUnavailable ? '服务未接入' : '在线翻译失败'"), '导入页把未接入和失败分开')
  assert(importer.includes('不会写入词库'), '导入页说明译文不入库')

  const serverRun = src('server/src/translate/run.ts')
  assert(serverRun.includes(BAIDU_NEEDLE), '百度走官方通用翻译地址')
  assert(!serverRun.includes('INSERT') && !serverRun.includes('linguabase'), '翻译结果不入库')

  if (failed) {
    console.error(`\n${failed} 项失败`)
    process.exit(1)
  }
  console.log('\n在线翻译回退单测全部通过 ✓')
}

main()
