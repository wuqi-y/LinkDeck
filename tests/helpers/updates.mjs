import { createHash, generateKeyPairSync } from 'node:crypto';
import { releaseFilePath } from '../../client/update/manifest.ts';
import { UPDATE_APP_ID } from '../../shared/updates.ts';
export const keys = () => generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
export function releaseFixture(version = '0.2.0') {
  const targets = [['darwin', 'x64', 'dmg'], ['darwin', 'x64', 'zip'], ['darwin', 'arm64', 'dmg'], ['darwin', 'arm64', 'zip'], ['win32', 'x64', 'exe'], ['win32', 'x64', 'feed']];
  const objects = targets.map(([platform, arch, kind]) => {
    const data = Buffer.from(`${version}:${platform}:${arch}:${kind}`);
    const file = { platform, arch, kind, path: releaseFilePath(version, { platform, arch, kind }), size: data.length, sha512: createHash('sha512').update(data).digest('base64') };
    return { file, data };
  });
  return { objects, release: { version, publishedAt: '2026-12-07T00:00:00.000Z', notes: `Changes for ${version}`, available: true, files: objects.map(object => object.file) } };
}
export const indexOf = (...releases) => ({ schema: 1, appId: UPDATE_APP_ID, releases });
