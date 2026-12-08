// =============================================================================
// 执行一次在线翻译。未配置、上游失败、响应里没有译文时抛 TranslateFailure，
// 调用方不得补一段假译文。
// =============================================================================

import { randomBytes } from 'node:crypto';
import { asString, isRecord, type TranslateProviderId, type TranslateRequest } from '../types';
import {
  BAIDU_TRANSLATE_ENDPOINT,
  baiduTargetLanguage,
  buildBaiduFormBody,
  parseBaiduTranslation,
  toBaiduLanguage,
} from './baidu';
import { TranslateFailure } from './failure';
import { selectTranslateProvider, type TranslateSettings } from './settings';

export interface TranslateRunResult {
  translatedText: string;
  detectedSource: string | null;
  provider: TranslateProviderId;
}

export interface TranslateRunOptions {
  fetchImpl?: typeof fetch;
  timeoutMs: number;
  /** 测试注入固定 salt。缺省用随机十六进制，不包含密钥。 */
  salt?: () => string;
}

function defaultSalt(): string {
  return randomBytes(8).toString('hex');
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function upstreamStatus(response: Response, parsed: unknown): TranslateFailure {
  if (isRecord(parsed)) {
    const code = parsed['error_code'];
    const message = asString(parsed['error_msg']);
    if ((typeof code === 'number' || typeof code === 'string') && message !== null) {
      return new TranslateFailure(
        502,
        'upstream_error',
        `翻译服务返回 HTTP ${response.status}（${String(code)}）：${message}`,
      );
    }
  }
  return new TranslateFailure(502, 'upstream_error', `翻译服务返回 HTTP ${response.status}`);
}

async function callUpstream(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ response: Response; parsed: unknown }> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TranslateFailure(502, 'upstream_error', `调用翻译服务失败：${message}`);
  }
  const parsed = await readJson(response);
  if (!response.ok) {
    throw upstreamStatus(response, parsed);
  }
  return { response, parsed };
}

async function runLibre(
  settings: TranslateSettings,
  request: TranslateRequest,
  options: TranslateRunOptions,
  fetchImpl: typeof fetch,
): Promise<TranslateRunResult> {
  const url = settings.libre.url;
  if (url === null) {
    throw new TranslateFailure(503, 'service_unavailable', '未配置 TRANSLATE_API_URL，翻译服务不可用');
  }

  const payload: Record<string, unknown> = {
    q: request.q,
    source: request.source,
    target: request.target,
    format: 'text',
  };
  if (settings.libre.apiKey !== null) {
    payload['api_key'] = settings.libre.apiKey;
  }

  const { parsed } = await callUpstream(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
    options.timeoutMs,
    fetchImpl,
  );

  if (parsed === null) {
    throw new TranslateFailure(502, 'upstream_error', '翻译服务返回了非 JSON 响应');
  }
  if (!isRecord(parsed)) {
    throw new TranslateFailure(502, 'upstream_error', '翻译服务响应格式不正确');
  }
  const translatedText = asString(parsed['translatedText']);
  if (translatedText === null) {
    throw new TranslateFailure(502, 'upstream_error', '翻译服务响应缺少 translatedText');
  }

  const detectedRaw = parsed['detectedLanguage'];
  const detectedSource = isRecord(detectedRaw)
    ? asString(detectedRaw['language'])
    : asString(detectedRaw);

  return {
    translatedText,
    detectedSource,
    provider: 'libretranslate',
  };
}

async function runBaidu(
  settings: TranslateSettings,
  request: TranslateRequest,
  options: TranslateRunOptions,
  fetchImpl: typeof fetch,
): Promise<TranslateRunResult> {
  const appId = settings.baidu.appId;
  const secret = settings.baidu.secret;
  if (appId === null || secret === null) {
    throw new TranslateFailure(
      503,
      'service_unavailable',
      '未配置 BAIDU_TRANSLATE_APP_ID / BAIDU_TRANSLATE_SECRET，翻译服务不可用',
    );
  }

  const from = toBaiduLanguage(request.source);
  const to = baiduTargetLanguage(request.target);
  const salt = (options.salt ?? defaultSalt)();
  const body = buildBaiduFormBody({
    q: request.q,
    from,
    to,
    appId,
    secret,
    salt,
  });

  const { parsed } = await callUpstream(
    BAIDU_TRANSLATE_ENDPOINT,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    },
    options.timeoutMs,
    fetchImpl,
  );

  if (parsed === null) {
    throw new TranslateFailure(502, 'upstream_error', '百度翻译返回了非 JSON 响应');
  }
  const translated = parseBaiduTranslation(parsed);
  return {
    translatedText: translated.text,
    detectedSource: request.source === 'auto' ? translated.from : null,
    provider: 'baidu',
  };
}

export async function runTranslate(
  settings: TranslateSettings,
  request: TranslateRequest,
  options: TranslateRunOptions,
): Promise<TranslateRunResult> {
  const selection = selectTranslateProvider(settings);
  if (!selection.ready) {
    throw new TranslateFailure(503, 'service_unavailable', selection.message);
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  if (selection.provider === 'baidu') {
    return runBaidu(settings, request, options, fetchImpl);
  }
  return runLibre(settings, request, options, fetchImpl);
}
