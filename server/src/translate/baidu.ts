// =============================================================================
// 百度翻译开放平台 · 通用文本翻译 API
// 文档：https://fanyi-api.baidu.com/  通用翻译（不是图片翻译 / OCR）
//
//   POST https://fanyi-api.baidu.com/api/trans/vip/translate
//   Content-Type: application/x-www-form-urlencoded
//   签名：MD5(appid + q + salt + 密钥)，32 位小写。
//   拼接签名时 q 使用原文，不做 URL encode；编码只发生在发出表单的时候。
// =============================================================================

import { createHash } from 'node:crypto';
import { asString, isRecord } from '../types';
import { TranslateFailure } from './failure';

/** 官方通用翻译 HTTPS 地址。不从环境变量猜测。 */
export const BAIDU_TRANSLATE_ENDPOINT = 'https://fanyi-api.baidu.com/api/trans/vip/translate';

/**
 * 公开接口用的语言代码 → 百度语种代码。
 * 只映射文档里写明、且本应用会传的常见别名（zh-CN、ja、fr…）。
 * 映射表里没有的代码原样交给百度，由上游拒绝，不擅自换成另一种语言。
 */
const BAIDU_LANG_ALIASES: Record<string, string> = {
  auto: 'auto',
  zh: 'zh',
  'zh-cn': 'zh',
  'zh-hans': 'zh',
  'zh-sg': 'zh',
  'zh-tw': 'cht',
  'zh-hk': 'cht',
  'zh-hant': 'cht',
  cht: 'cht',
  en: 'en',
  'en-us': 'en',
  'en-gb': 'en',
  ja: 'jp',
  jp: 'jp',
  ko: 'kor',
  kor: 'kor',
  fr: 'fra',
  fra: 'fra',
  es: 'spa',
  spa: 'spa',
  pt: 'pt',
  'pt-br': 'pt',
  de: 'de',
  ru: 'ru',
  it: 'it',
  vi: 'vie',
  vie: 'vie',
  th: 'th',
  ar: 'ara',
  ara: 'ara',
  yue: 'yue',
  wyw: 'wyw',
};

export function toBaiduLanguage(code: string): string {
  const key = code.trim().toLowerCase();
  return BAIDU_LANG_ALIASES[key] ?? key;
}

/** 百度规定目标语言不能是 auto。在发请求前拒绝，而不是让上游猜一个方向。 */
export function baiduTargetLanguage(code: string): string {
  const mapped = toBaiduLanguage(code);
  if (mapped === 'auto') {
    throw new TranslateFailure(400, 'bad_request', '百度翻译的目标语言不能是 auto');
  }
  return mapped;
}

/** appid + q + salt + 密钥 的 MD5，32 位小写。q 必须是未做 URL encode 的原文。 */
export function baiduSign(appId: string, q: string, salt: string, secret: string): string {
  return createHash('md5').update(`${appId}${q}${salt}${secret}`, 'utf8').digest('hex');
}

export function buildBaiduFormBody(input: {
  q: string;
  from: string;
  to: string;
  appId: string;
  secret: string;
  salt: string;
}): string {
  const params = new URLSearchParams();
  params.set('q', input.q);
  params.set('from', input.from);
  params.set('to', input.to);
  params.set('appid', input.appId);
  params.set('salt', input.salt);
  params.set('sign', baiduSign(input.appId, input.q, input.salt, input.secret));
  return params.toString();
}

export interface BaiduTranslation {
  text: string;
  from: string | null;
  to: string | null;
}

function errorCodeOf(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return null;
}

/**
 * 成功体：{ from, to, trans_result: [{ src, dst }] }。
 * 失败体即使 HTTP 200 也会带 error_code（52000 表示成功，其余都是失败）。
 * 没有 dst 就不编造译文。多段（百度按换行拆开）用换行拼回，不丢段。
 */
export function parseBaiduTranslation(payload: unknown): BaiduTranslation {
  if (!isRecord(payload)) {
    throw new TranslateFailure(502, 'upstream_error', '百度翻译响应格式不正确');
  }

  const errorCode = errorCodeOf(payload['error_code']);
  if (errorCode !== null && errorCode !== '52000') {
    const errorMsg = asString(payload['error_msg']) ?? '百度翻译返回错误';
    throw new TranslateFailure(502, 'upstream_error', `百度翻译失败（${errorCode}）：${errorMsg}`);
  }

  const rows = payload['trans_result'];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TranslateFailure(502, 'upstream_error', '百度翻译响应缺少 trans_result');
  }

  const parts: string[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const dst = asString(row['dst']);
    if (dst === null) continue;
    parts.push(dst);
  }

  const text = parts.join('\n');
  if (text.trim() === '') {
    throw new TranslateFailure(502, 'upstream_error', '百度翻译未返回译文');
  }

  return {
    text,
    from: asString(payload['from']),
    to: asString(payload['to']),
  };
}
