// =============================================================================
// 阿里云邮件推送（DirectMail）SingleSendMail · RPC 签名实现
// -----------------------------------------------------------------------------
// 文档：https://help.aliyun.com/document_detail/29414.html
// 依赖：Node 22 全局 fetch + node:crypto（零新增第三方依赖）。
// 密钥只从 MailConfig 读（来自 .env），不写日志、不进响应体。
// =============================================================================

import { createHmac, randomUUID } from 'node:crypto';
import type { MailConfig } from '../config';
import { ApiError } from '../http/errors';
import type { MailProvider, SendMailInput } from './provider';

const DM_ENDPOINT = 'https://dm.aliyuncs.com/';
const DM_ACTION = 'SingleSendMail';
const DM_VERSION = '2015-11-23';
const SEND_TIMEOUT_MS = 15_000;

/** RFC3986 percent-encode（阿里云签名专用：空格 %20，不编码 ~!*'()） */
function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/\*/g, '%2A')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

/** 构造 RPC 签名：HMAC-SHA256(AccessKeySecret&, StringToSign) → Base64 */
function sign(params: Record<string, string>, secret: string): string {
  const sorted = Object.keys(params)
    .filter((k) => k !== 'Signature')
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k] ?? '')}`)
    .join('&');
  const stringToSign = `POST&${percentEncode('/')}&${percentEncode(sorted)}`;
  return createHmac('sha256', `${secret}&`).update(stringToSign).digest('base64');
}

interface DmResponse {
  Code?: string;
  Message?: string;
  RequestId?: string;
}

export class AliyunDmMailProvider implements MailProvider {
  readonly name = 'aliyun-dm';

  constructor(
    private readonly config: MailConfig,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async send(input: SendMailInput): Promise<void> {
    const { accessKeyId, accessKeySecret } = this.config;
    if (!accessKeyId || !accessKeySecret) {
      throw ApiError.serviceUnavailable('邮件服务未接入');
    }
    if (!this.config.fromAddress) {
      throw ApiError.serviceUnavailable('邮件服务未接入（发件地址未配置）');
    }

    const params: Record<string, string> = {
      Action: DM_ACTION,
      Version: DM_VERSION,
      Format: 'JSON',
      AccessKeyId: accessKeyId,
      SignatureMethod: 'HMAC-SHA256',
      SignatureVersion: '1.1',
      SignatureNonce: randomUUID(),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      RegionId: this.config.region,
      AccountName: this.config.fromAddress,
      ReplyToAddress: 'true',
      AddressType: '1',
      ToAddress: input.to,
      Subject: input.subject,
      TextBody: input.text,
    };
    if (this.config.fromName) params.FromAlias = this.config.fromName;

    const signature = sign(params, accessKeySecret);
    const body = new URLSearchParams({ ...params, Signature: signature }).toString();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(DM_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
      const text = await response.text();
      let payload: DmResponse = {};
      try {
        payload = (JSON.parse(text) ?? {}) as DmResponse;
      } catch {
        // 非 JSON 响应一律视为上游异常（不假报成功）
        throw ApiError.upstream('邮件服务返回了无法解析的响应');
      }
      if (!response.ok || payload.Code !== 'Success') {
        // 只回通用文案与厂商 Code，不输出 Message 中可能含的账号信息
        throw ApiError.upstream(`邮件发送失败${payload.Code ? `（${payload.Code}）` : ''}`);
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      const aborted = err instanceof Error && err.name === 'AbortError';
      throw ApiError.upstream(aborted ? '邮件服务响应超时' : '邮件服务暂时不可用');
    } finally {
      clearTimeout(timer);
    }
  }
}
