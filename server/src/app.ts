// =============================================================================
// Express 应用装配
// =============================================================================

import cors from 'cors';
import express from 'express';
import type { AppConfig } from './config';
import type { DictionaryRepository } from './db/repository';
import { errorHandler, notFoundHandler } from './http/errors';
import type { AsrService } from './asr/service';
import type { OcrPipeline } from './ocr/pipeline';
import { createAdminRouter } from './routes/admin';
import { createAsrRouter } from './routes/asr';
import { createConvertRouter } from './routes/convert';
import { ConvertStore } from './db/convertStore';
import { createDictionaryRouter } from './routes/dictionary';
import { createHealthRouter } from './routes/health';
import { createOcrRouter } from './routes/ocr';
import { createTranslateRouter } from './routes/translate';
import { createAiRouter } from './routes/ai';
import { createAuthRouter } from './routes/auth';
import type { MailProvider } from './mail/provider';
import { VerificationCodeStore } from './mail/codeStore';
import path from 'path';

/** 翻译服务超时（与 Paddle 超时解耦）。 */
const TRANSLATE_TIMEOUT_MS = 15_000;

export interface AppDeps {
  config: AppConfig;
  repository: DictionaryRepository;
  pipeline: OcrPipeline;
  asr: AsrService;
  convertStore: ConvertStore;
  /** 邮件 provider（null = 未接入，发码接口如实 503）；测试可注入打桩实现。 */
  mailProvider?: MailProvider | null;
  /** 验证码存储（测试可注入）。缺省用默认 TTL 配置。 */
  verificationCodes?: VerificationCodeStore;
  /** 仅测试注入的打桩 fetch（默认未定义，走真实云端 LLM）。 */
  aiFetchImpl?: typeof fetch;
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', false);

  // CORS：只放行 CORS_ORIGIN 里显式配置的来源，绝不使用 * 通配
  if (deps.config.corsOrigins.length > 0) {
    const allowList = new Set(deps.config.corsOrigins);
    app.use(
      cors({
        origin: (origin, callback) => {
          // 同源 / 服务端直连（无 Origin 头）一律放行；浏览器跨域时精确匹配
          if (origin === undefined || allowList.has(origin)) {
            callback(null, true);
            return;
          }
          callback(null, false);
        },
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['authorization', 'content-type'],
        credentials: false,
        maxAge: 600,
      }),
    );
  }
  
// serve 静态 HTML
  app.use(express.static(path.join(__dirname, '..')));

  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createHealthRouter({ repository: deps.repository, config: deps.config }));
  app.use(
    '/api',
    createOcrRouter({ pipeline: deps.pipeline, ocrPublicEnabled: deps.config.ocrPublicEnabled }),
  );
  app.use(
    '/api',
    createTranslateRouter({
      translate: deps.config.translate,
      timeoutMs: TRANSLATE_TIMEOUT_MS,
    }),
  );
  app.use('/api', createAsrRouter({ service: deps.asr }));
  app.use(
    '/api',
    createConvertRouter({
      store: deps.convertStore,
      config: deps.config,
      pipeline: deps.pipeline,
    }),
  );
  app.use('/api', createDictionaryRouter({ repository: deps.repository }));
  app.use('/api', createAiRouter({ config: deps.config.ai, fetchImpl: deps.aiFetchImpl }));
  // 老测试/部分配置可能缺 mail 字段：缺省用与 config.ts 一致的默认值，不炸装配
  const mailCfg = deps.config.mail;
  const codes =
    deps.verificationCodes ??
    new VerificationCodeStore({
      ttlMs: mailCfg?.codeTtlMs ?? 300_000,
      resendCooldownMs: mailCfg?.resendCooldownMs ?? 60_000,
      maxVerifyAttempts: mailCfg?.maxVerifyAttempts ?? 5,
    });
  app.use(
    '/api',
    createAuthRouter({ provider: deps.mailProvider ?? null, codes }),
  );
  app.use(
    '/api',
    createAdminRouter({ pipeline: deps.pipeline, adminApiKey: deps.config.adminApiKey }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
