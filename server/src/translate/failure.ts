// 翻译上游失败。路由层把它映射成既有的 400 / 502 / 503，响应里不带密钥。

export type TranslateFailureCode = 'bad_request' | 'upstream_error' | 'service_unavailable';

export class TranslateFailure extends Error {
  readonly status: number;
  readonly code: TranslateFailureCode;

  constructor(status: number, code: TranslateFailureCode, message: string) {
    super(message);
    this.name = 'TranslateFailure';
    this.status = status;
    this.code = code;
  }
}
