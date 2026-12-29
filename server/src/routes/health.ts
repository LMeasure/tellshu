// =============================================================================
// GET /api/health
// =============================================================================

import { Router } from 'express';
import type { DictionaryRepository } from '../db/repository';
import type { AppConfig } from '../config';
import { asyncHandler } from '../http/errors';
import { selectTranslateProvider } from '../translate/settings';
import type { HealthResponse } from '../types';

export interface HealthRouteDeps {
  repository: DictionaryRepository;
  config: AppConfig;
}

export function createHealthRouter(deps: HealthRouteDeps): Router {
  const router = Router();

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const databaseOk = await deps.repository.healthCheck();
      const body: HealthResponse = {
        status: databaseOk ? 'ok' : 'degraded',
        service: 'shutree-server',
        time: new Date().toISOString(),
        database: databaseOk ? 'ok' : 'error',
        paddleConfigured: deps.config.paddle.accessToken !== '',
        translateConfigured: selectTranslateProvider(deps.config.translate).ready,
        ocrPublicEnabled: deps.config.ocrPublicEnabled,
        mailConfigured:
          deps.config.mail.accessKeyId !== null &&
          deps.config.mail.accessKeySecret !== null &&
          deps.config.mail.fromAddress !== '',
      };
      res.status(databaseOk ? 200 : 503).json(body);
    }),
  );

  return router;
}
