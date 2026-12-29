// =============================================================================
// 邮件投递抽象（可切换 provider）
// -----------------------------------------------------------------------------
// 业务代码只依赖 MailProvider 接口；换厂商（Resend / SendGrid / 腾讯）只需
// 新增一个实现并在 index.ts 装配处替换，不改路由与验证码逻辑。
// 未配置凭据时由 resolveMailProvider 返回 null，路由如实 503。
// =============================================================================

import type { MailConfig } from '../config';
import { AliyunDmMailProvider } from './aliyunDm';
import type { VerificationPurpose } from './codeStore';

export interface SendMailInput {
  to: string;
  subject: string;
  /** 纯文本正文（验证码邮件不需要 HTML） */
  text: string;
}

export interface MailProvider {
  /** 厂商标识，仅用于 health 回显，不含密钥 */
  readonly name: string;
  send(input: SendMailInput): Promise<void>;
}

/** 凭据齐备才返回 provider；否则 null（路由 503，不假发信） */
export function resolveMailProvider(config: MailConfig): MailProvider | null {
  if (
    !config.accessKeyId ||
    !config.accessKeySecret ||
    !config.fromAddress
  ) {
    return null;
  }
  return new AliyunDmMailProvider(config);
}

/** 验证码邮件文案（中英双语，明确用途与有效期，不含内部细节） */
export function buildVerificationMail(
  purpose: VerificationPurpose,
  code: string,
  expiresInSec: number,
): SendMailInput {
  const minutes = Math.max(1, Math.ceil(expiresInSec / 60));
  const isRegister = purpose === 'register';
  const action = isRegister ? '注册邮箱验证' : '重置密码';
  return {
    to: '', // 由调用方填入真实收件地址（这里留空只是模板）
    subject: `【述树】${action}验证码`,
    text:
      `你的述树${action}验证码是：${code}\n\n` +
      `验证码 ${minutes} 分钟内有效，仅可使用一次。\n` +
      `如果不是你本人操作，请忽略这封邮件。\n\n` +
      `ShuShu verification code for ${isRegister ? 'registration' : 'password reset'}: ${code}\n` +
      `Valid for ${minutes} minutes, single use. Ignore this email if it was not you.`,
  };
}
