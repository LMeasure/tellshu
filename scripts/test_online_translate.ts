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
import {
  BAIDU_TRANSLATE_ENDPOINT,
  baiduSign,
  buildBaiduFormBody,
  toBaiduLanguage,
} from '../server/src/translate/baidu'
import { TranslateFailure } from '../server/src/translate/failure'
import { runTranslate } from '../server/src/translate/run'
import { selectTranslateProvider, translateSettingsFromEnv } from '../server/src/translate/settings'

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

const APP_ID = '2015063000000001'
const SECRET = 'super-secret-key'
const LIBRE_URL = 'https://libre.example/translate'

function settings(patch: {
  provider?: string | null
  url?: string | null
  apiKey?: string | null
  appId?: string | null
  secret?: string | null
} = {}) {
  return {
    provider: patch.provider === undefined ? null : patch.provider,
    libre: {
      url: patch.url === undefined ? null : patch.url,
      apiKey: patch.apiKey === undefined ? null : patch.apiKey,
    },
    baidu: {
      appId: patch.appId === undefined ? null : patch.appId,
      secret: patch.secret === undefined ? null : patch.secret,
    },
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function captureFetch(handler: (body: string, url: string) => Response) {
  const calls: Array<{ url: string; body: string; contentType: string }> = []
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, body, contentType: headers.get('content-type') ?? '' })
    return handler(body, url)
  }) as typeof fetch
  return { fetchImpl, calls }
}

async function rejects(run: () => Promise<unknown>, pred: (error: unknown) => boolean, msg: string) {
  try {
    await run()
    assert(false, msg)
  } catch (error) {
    assert(pred(error), msg)
  }
}

async function backend(): Promise<void> {
  console.log('[签名] 百度官方示例，签名用未编码原文')
  assert(
    baiduSign('2015063000000001', 'apple', '65478', '1234567890') === 'a1a7461d92e5194c5cae3182b5b24de1',
    'apple/65478 示例签名',
  )
  assert(
    baiduSign('2015063000000001', 'apple', '1435660288', '12345678') === 'f89f9594663708c1605f3d736d01d2d4',
    'apple/1435660288 示例签名',
  )
  const q = '你好 world'
  const form = buildBaiduFormBody({ q, from: 'zh', to: 'en', appId: APP_ID, secret: SECRET, salt: '65478' })
  const params = new URLSearchParams(form)
  assert(params.get('q') === q, '表单里的 q 解出来是原文')
  assert(params.get('sign') === baiduSign(APP_ID, q, '65478', SECRET), 'sign 按未编码原文计算')
  assert(!form.includes(SECRET), '密钥不出现在请求体')
  assert(params.get('secret') === null, '没有 secret 字段')
  const encodedQ = form.split('&').find((part) => part.startsWith('q='))?.slice(2)
  assert(encodedQ !== undefined && encodedQ !== q, '发出去的 q 做了 URL encode')
  assert(encodedQ !== undefined && decodeURIComponent(encodedQ.replace(/\+/g, ' ')) === q, '编码可还原成原文')
  assert(toBaiduLanguage('zh-CN') === 'zh', 'zh-CN 映射成百度 zh')
  assert(toBaiduLanguage('ja') === 'jp', 'ja 映射成百度 jp')
  assert(toBaiduLanguage('fr') === 'fra', 'fr 映射成百度 fra')
  assert(toBaiduLanguage('klingon') === 'klingon', '未知语言原样交给百度')

  console.log('[选择] 只配一种就用那一种；两种都配默认 LibreTranslate')
  const none = selectTranslateProvider(settings())
  assert(!none.ready && /TRANSLATE_API_URL/.test(none.message), '都没配 → 不可用')
  const onlyLibre = selectTranslateProvider(settings({ url: LIBRE_URL }))
  assert(onlyLibre.ready && onlyLibre.provider === 'libretranslate', '只配 LibreTranslate')
  const onlyBaidu = selectTranslateProvider(settings({ appId: APP_ID, secret: SECRET }))
  assert(onlyBaidu.ready && onlyBaidu.provider === 'baidu', '只配百度')
  const halfBaidu = selectTranslateProvider(settings({ appId: APP_ID }))
  assert(!halfBaidu.ready, '只填了 APPID 不算接入')
  const both = selectTranslateProvider(settings({ url: LIBRE_URL, appId: APP_ID, secret: SECRET }))
  assert(both.ready && both.provider === 'libretranslate', '两种都配默认 LibreTranslate')
  const forced = selectTranslateProvider(settings({ provider: 'baidu', url: LIBRE_URL, appId: APP_ID, secret: SECRET }))
  assert(forced.ready && forced.provider === 'baidu', 'TRANSLATE_PROVIDER=baidu 强制百度')
  const forcedMissing = selectTranslateProvider(settings({ provider: 'baidu', url: LIBRE_URL }))
  assert(!forcedMissing.ready && /BAIDU_TRANSLATE_APP_ID/.test(forcedMissing.message), '指定百度但没密钥就 503，不偷偷改用 LibreTranslate')
  const unknown = selectTranslateProvider(settings({ provider: 'google', url: LIBRE_URL }))
  assert(!unknown.ready && /无法识别/.test(unknown.message), '无法识别的提供方不静默换上游')
  const fromEnv = translateSettingsFromEnv({
    TRANSLATE_PROVIDER: ' Libre ',
    TRANSLATE_API_URL: ` ${LIBRE_URL} `,
    TRANSLATE_API_KEY: '   ',
    BAIDU_TRANSLATE_APP_ID: ' app ',
    BAIDU_TRANSLATE_SECRET: '',
  })
  assert(fromEnv.provider === 'libretranslate', 'Libre 别名')
  assert(fromEnv.libre.url === LIBRE_URL && fromEnv.libre.apiKey === null, 'URL 去空白，空 key 视为未填')
  assert(fromEnv.baidu.appId === 'app' && fromEnv.baidu.secret === null, '密钥空白视为未填')

  console.log('[LibreTranslate] 原路径仍转发，缺译文不编造')
  const idle = captureFetch(() => jsonResponse({ translatedText: '不应被调用' }))
  await rejects(
    () => runTranslate(settings(), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: idle.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && error.status === 503 && idle.calls.length === 0 && !error.message.includes(SECRET),
    '未配置不发请求',
  )
  const libre = captureFetch(() => jsonResponse({ translatedText: '苹果', detectedLanguage: { language: 'en' } }))
  const ok = await runTranslate(
    settings({ url: LIBRE_URL, apiKey: 'libre-key', appId: APP_ID, secret: SECRET }),
    { q: 'apple', source: 'en', target: 'zh' },
    { fetchImpl: libre.fetchImpl, timeoutMs: 1000 },
  )
  assert(ok.translatedText === '苹果' && ok.provider === 'libretranslate' && ok.detectedSource === 'en', 'LibreTranslate 返回原文译文和来源')
  assert(libre.calls.length === 1 && libre.calls[0]?.url === LIBRE_URL, '两种都配时仍打 LibreTranslate')
  assert(libre.calls[0]?.contentType === 'application/json', 'LibreTranslate 仍是 JSON')
  const libreBody = JSON.parse(libre.calls[0]?.body ?? '{}') as Record<string, unknown>
  assert(
    libreBody.q === 'apple' && libreBody.source === 'en' && libreBody.target === 'zh' && libreBody.format === 'text' && libreBody.api_key === 'libre-key',
    '请求体保持 q/source/target/format，并带上 api_key',
  )
  const noKey = captureFetch(() => jsonResponse({ translatedText: '苹果', detectedLanguage: 'en' }))
  const plain = await runTranslate(
    settings({ url: LIBRE_URL }),
    { q: 'apple', source: 'auto', target: 'zh' },
    { fetchImpl: noKey.fetchImpl, timeoutMs: 1000 },
  )
  assert(plain.detectedSource === 'en', 'detectedLanguage 字符串也能读出')
  const noKeyBody = JSON.parse(noKey.calls[0]?.body ?? '{}') as Record<string, unknown>
  assert(!('api_key' in noKeyBody), '没配 key 就不发送 api_key')
  const missing = captureFetch(() => jsonResponse({ translation: '苹果' }))
  await rejects(
    () => runTranslate(settings({ url: LIBRE_URL }), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: missing.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && error.status === 502 && /translatedText/.test(error.message),
    '缺少 translatedText 时失败，不用别的字段冒充译文',
  )
  const blank = captureFetch(() => jsonResponse({ translatedText: '   ' }))
  await rejects(
    () => runTranslate(settings({ url: LIBRE_URL }), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: blank.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && error.status === 502,
    '空白译文视为没有译文',
  )

  console.log('[百度] 官方地址、签名、失败不返回译文')
  const baidu = captureFetch(() => jsonResponse({ from: 'en', to: 'zh', trans_result: [{ src: 'apple', dst: '苹果' }] }))
  const baiduOk = await runTranslate(
    settings({ provider: 'baidu', url: LIBRE_URL, appId: APP_ID, secret: SECRET }),
    { q: 'apple', source: 'auto', target: 'zh' },
    { fetchImpl: baidu.fetchImpl, timeoutMs: 1000, salt: () => '65478' },
  )
  assert(baiduOk.translatedText === '苹果' && baiduOk.provider === 'baidu' && baiduOk.detectedSource === 'en', '百度成功结果带来源')
  assert(baidu.calls[0]?.url === BAIDU_TRANSLATE_ENDPOINT && !baidu.calls[0].url.includes('?'), '打到官方地址，密钥不进 URL')
  assert(baidu.calls[0]?.contentType === 'application/x-www-form-urlencoded', '百度用表单')
  const sent = new URLSearchParams(baidu.calls[0]?.body ?? '')
  assert(sent.get('q') === 'apple' && sent.get('from') === 'auto' && sent.get('to') === 'zh', '百度字段 from/to')
  assert(sent.get('sign') === baiduSign(APP_ID, 'apple', '65478', SECRET), '请求里的 sign 与原文签名一致')
  assert(!(baidu.calls[0]?.body ?? '').includes(SECRET), '请求体不含密钥')

  const mapped = captureFetch(() =>
    jsonResponse({
      from: 'zh',
      to: 'en',
      error_code: 52000,
      trans_result: [
        { src: '苹果', dst: 'apple' },
        { src: '香蕉', dst: 'banana' },
      ],
    }),
  )
  const lines = await runTranslate(
    settings({ appId: APP_ID, secret: SECRET }),
    { q: '苹果\n香蕉', source: 'zh-CN', target: 'en' },
    { fetchImpl: mapped.fetchImpl, timeoutMs: 1000, salt: () => '1' },
  )
  assert(lines.translatedText === 'apple\nbanana' && lines.detectedSource === null, '多段译文按换行拼回，显式源语言不算检测结果')
  const mappedParams = new URLSearchParams(mapped.calls[0]?.body ?? '')
  assert(mappedParams.get('from') === 'zh' && mappedParams.get('to') === 'en', 'zh-CN 发出去是 zh')
  assert(mappedParams.get('sign') === baiduSign(APP_ID, '苹果\n香蕉', '1', SECRET), '换行原文参与签名')

  const signedWrong = captureFetch(() =>
    jsonResponse({
      error_code: '54001',
      error_msg: 'Invalid Sign',
      trans_result: [{ src: 'apple', dst: '不要采用这段假译文' }],
    }),
  )
  await rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: signedWrong.fetchImpl,
        timeoutMs: 1000,
        salt: () => '9',
      }),
    (error) =>
      error instanceof TranslateFailure &&
      error.status === 502 &&
      /54001/.test(error.message) &&
      /Invalid Sign/.test(error.message) &&
      !error.message.includes('不要采用') &&
      !error.message.includes(SECRET),
    '签名错误即使带着 dst 也不当译文',
  )
  const emptyDst = captureFetch(() => jsonResponse({ trans_result: [{ src: 'apple', dst: '  ' }] }))
  await rejects(
    () => runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: emptyDst.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && /未返回译文/.test(error.message),
    '空 dst 不编造译文',
  )
  const httpFail = captureFetch(() => jsonResponse({ error_code: 52003, error_msg: 'Unauthorized' }, 500))
  await rejects(
    () => runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: httpFail.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && error.status === 502 && /HTTP 500/.test(error.message) && /52003/.test(error.message),
    '上游 HTTP 错误如实失败',
  )
  const down = captureFetch(() => {
    throw new Error('socket hang up')
  })
  await rejects(
    () => runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, { fetchImpl: down.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && /socket hang up/.test(error.message) && !error.message.includes(SECRET),
    '网络失败不带密钥',
  )
  const autoTarget = captureFetch(() => jsonResponse({ translatedText: '不应被调用' }))
  await rejects(
    () => runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'auto' }, { fetchImpl: autoTarget.fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof TranslateFailure && error.status === 400 && /auto/.test(error.message) && autoTarget.calls.length === 0,
    '百度目标语言不能是 auto，且不会发请求',
  )
}

async function main(): Promise<void> {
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
  assert(reader.includes('<WordPopover'), '阅读器单击查词挂上 WordPopover')
  assert(reader.includes('lookupWordVariants'), '阅读器查词走词形候选，不退回整本扫描')
  const readerCard = src('src/components/word/WordPopover.tsx')
  const readerMiss = readerCard.indexOf('词库未收录')
  assert(
    readerMiss > 0 && readerCard.slice(readerMiss, readerMiss + 400).includes('<OnlineWordTranslation'),
    '阅读器单词卡未收录处提供在线翻译',
  )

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

  await backend()

  if (failed) {
    console.error(`\n${failed} 项失败`)
    process.exit(1)
  }
  console.log('\n在线翻译回退单测全部通过 ✓')
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
