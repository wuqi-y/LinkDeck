import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { capture } from './package-utils.ts';

/** Match AgentPilot's policy: explicit certificate, local Developer ID, then ad-hoc. */
export function macSigning(env = process.env, identities = () => capture('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'])) {
  const name = env.CSC_NAME?.trim();
  const certificate = env.CSC_LINK?.trim();
  if (certificate && !certificate.startsWith('https://') && !certificate.startsWith('file://') && !/^[A-Za-z0-9+/=]+$/.test(certificate) && !existsSync(resolve(certificate))) {
    throw new Error('CSC_LINK 指定的签名证书文件不存在');
  }
  if (name === '-') {
    if (certificate) throw new Error('CSC_NAME=- 与 CSC_LINK 证书配置冲突');
    return { identity: '-', stable: false };
  }
  if (name || certificate) return { identity: name, stable: true };
  const identity = env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' ? undefined
    : identities().match(/^\s*\d+\)\s+[A-Fa-f0-9]+\s+"(Developer ID Application: .+)"\s*$/m)?.[1];
  return { identity: identity || '-', stable: Boolean(identity) };
}

export function verifyMacSignature(app: string, stable: boolean) {
  // A broken certificate signature must fail; never silently replace it with ad-hoc.
  capture('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  const info = capture('/usr/bin/codesign', ['--display', '--verbose=4', app]);
  if (stable && (!info.includes('Authority=Developer ID Application:') || !/^TeamIdentifier=(?!not set).+/m.test(info))) {
    throw new Error('已配置 Apple 证书，但产物没有有效的 Developer ID Application 身份');
  }
  if (!stable && !info.includes('Signature=adhoc')) throw new Error('产物未使用预期的 ad-hoc 自签名');
  console.log(`macOS 签名校验通过：${stable ? 'Developer ID' : 'ad-hoc'} · ${app}`);
}
