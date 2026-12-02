// =============================================================================
// POST /api/translate
// 请求体保持 q / source / target。响应在原字段之外附加 provider，
// 标明这段文字来自百度翻译还是 LibreTranslate，不是词库词条。
// 没有可用上游、上游失败、或响应里没有译文时返回 4xx/5xx，不编造译文。
// =============================================================================

import { Router } from 'express';
import type { TranslateConfig } from '../config';
import { ApiError, asyncHandler } from '../http/errors';
import { TranslateFailure } from '../translate/failure';
import { runTranslate } from '../translate/run';
import { asString, isRecord, type TranslateRequest, type TranslateResponse } from '../types';

export interface TranslateRouteDeps {
  translate: TranslateConfig;
  timeoutMs: number;
  /** 测试注入。缺省用全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 测试注入固定 salt，避免断言随机数。 */
  salt?: () => string;
}

const MAX_TEXT_LENGTH = 5000;
const LANGUAGE_CODE = /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z]{2,4})?)$/;

function readBody(body: unknown): TranslateRequest {
  if (!isRecord(body)) {
    throw ApiError.badRequest('请求体必须是 JSON 对象');
  }
  const q = asString(body['q']);
  if (q === null) {
    throw ApiError.badRequest('缺少待翻译文本 q');
  }
  if (q.length > MAX_TEXT_LENGTH) {
    throw ApiError.badRequest(`q 过长（上限 ${MAX_TEXT_LENGTH} 字符）`);
  }

  const source = asString(body['source']) ?? 'auto';
  const target = asString(body['target']) ?? 'zh';
  if (!LANGUAGE_CODE.test(source) || !LANGUAGE_CODE.test(target)) {
    throw ApiError.badRequest('source / target 必须是语言代码，如 en / zh / auto');
  }

  return { q, source, target };
}

function rethrowTranslate(error: unknown): never {
  if (error instanceof TranslateFailure) {
    if (error.code === 'bad_request') throw ApiError.badRequest(error.message);
    if (error.code === 'service_unavailable') throw ApiError.serviceUnavailable(error.message);
    throw ApiError.upstream(error.message);
  }
  throw error;
}

export function createTranslateRouter(deps: TranslateRouteDeps): Router {
  const router = Router();

  router.post(
    '/translate',
    asyncHandler(async (req, res) => {
      const request = readBody(req.body);
      let outcome;
      try {
        outcome = await runTranslate(deps.translate, request, {
          fetchImpl: deps.fetchImpl,
          timeoutMs: deps.timeoutMs,
          salt: deps.salt,
        });
      } catch (error) {
        rethrowTranslate(error);
      }

      const body: TranslateResponse = {
        translatedText: outcome.translatedText,
        source: request.source,
        target: request.target,
        detectedSource: outcome.detectedSource,
        provider: outcome.provider,
      };
      res.json(body);
    }),
  );

  return router;
}
