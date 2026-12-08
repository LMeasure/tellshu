// =============================================================================
// 在线翻译提供方选择。
//
// 两种上游可以同时写在环境变量里：
//   libretranslate —— TRANSLATE_API_URL（可选 TRANSLATE_API_KEY）
//   baidu          —— BAIDU_TRANSLATE_APP_ID + BAIDU_TRANSLATE_SECRET
//
// TRANSLATE_PROVIDER 显式指定用哪一个。留空时：
//   只配齐一种 → 用那一种；
//   两种都配齐 → 默认 libretranslate，避免后加的百度密钥悄悄换掉既有上游；
//   都没配齐   → 不可用（路由返回 503，不编造译文）。
// =============================================================================

import type { TranslateProviderId } from '../types';

export interface TranslateSettings {
  /**
   * null = 自动选择。
   * 'libretranslate' | 'baidu' = 显式指定。
   * 其它字符串 = 无法识别，请求时如实 503，不静默改用另一种。
   */
  provider: string | null;
  libre: {
    url: string | null;
    apiKey: string | null;
  };
  baidu: {
    appId: string | null;
    secret: string | null;
  };
}

export type TranslateSelection =
  | { ready: true; provider: TranslateProviderId }
  | { ready: false; message: string };

type EnvSource = Record<string, string | undefined>;

function envString(env: EnvSource, name: string): string | null {
  const raw = env[name];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function parseProviderSwitch(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.toLowerCase();
  if (value === 'libre' || value === 'libretranslate') return 'libretranslate';
  if (value === 'baidu') return 'baidu';
  return value;
}

/** 只读翻译相关变量。不读取、不要求 DATABASE_URL 等其它配置。 */
export function translateSettingsFromEnv(env: EnvSource): TranslateSettings {
  return {
    provider: parseProviderSwitch(envString(env, 'TRANSLATE_PROVIDER')),
    libre: {
      url: envString(env, 'TRANSLATE_API_URL'),
      apiKey: envString(env, 'TRANSLATE_API_KEY'),
    },
    baidu: {
      appId: envString(env, 'BAIDU_TRANSLATE_APP_ID'),
      secret: envString(env, 'BAIDU_TRANSLATE_SECRET'),
    },
  };
}

export function libreTranslateReady(settings: TranslateSettings): boolean {
  return settings.libre.url !== null;
}

export function baiduTranslateReady(settings: TranslateSettings): boolean {
  return settings.baidu.appId !== null && settings.baidu.secret !== null;
}

export function selectTranslateProvider(settings: TranslateSettings): TranslateSelection {
  const libre = libreTranslateReady(settings);
  const baidu = baiduTranslateReady(settings);
  const explicit = settings.provider;

  if (explicit === null) {
    if (libre && baidu) return { ready: true, provider: 'libretranslate' };
    if (baidu) return { ready: true, provider: 'baidu' };
    if (libre) return { ready: true, provider: 'libretranslate' };
    return {
      ready: false,
      message:
        '未配置翻译服务（需要 TRANSLATE_API_URL，或同时配置 BAIDU_TRANSLATE_APP_ID 与 BAIDU_TRANSLATE_SECRET），翻译服务不可用',
    };
  }

  if (explicit === 'baidu') {
    if (!baidu) {
      return {
        ready: false,
        message:
          '已指定 TRANSLATE_PROVIDER=baidu，但未同时配置 BAIDU_TRANSLATE_APP_ID 与 BAIDU_TRANSLATE_SECRET',
      };
    }
    return { ready: true, provider: 'baidu' };
  }

  if (explicit === 'libretranslate') {
    if (!libre) {
      return {
        ready: false,
        message: '已指定 TRANSLATE_PROVIDER=libretranslate，但未配置 TRANSLATE_API_URL',
      };
    }
    return { ready: true, provider: 'libretranslate' };
  }

  return {
    ready: false,
    message: `TRANSLATE_PROVIDER 无法识别（${explicit}）。只能是 libretranslate 或 baidu`,
  };
}
