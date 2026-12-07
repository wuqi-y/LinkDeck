import { createHash } from 'node:crypto';
import { S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand, HeadObjectCommand, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import type { ReleaseStore } from './r2-publish.ts';
import { MAX_INDEX_BYTES } from '../client/update/manifest.ts';
import type { StoredObject } from './r2-retention.ts';

export function r2Store(env = process.env): ReleaseStore {
  const required = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
  for (const key of required) if (!env[key]?.trim()) throw new Error(`请在本地 .env 填写 ${key}`);
  const endpoint = new URL(env.R2_ENDPOINT!);
  if (endpoint.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('R2_ENDPOINT 必须是账户的 HTTPS S3 endpoint');
  const Bucket = env.R2_BUCKET!;
  const client = new S3Client({ region: 'auto', endpoint: endpoint.href, forcePathStyle: true,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY! },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 3,
    // Bound stalls, not the duration of a healthy large installer upload.
    requestHandler: { connectionTimeout: 10_000, socketTimeout: 60_000 } });
  return {
    async list() {
      const result: StoredObject[] = []; let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket, ContinuationToken: token }));
        for (const object of page.Contents ?? []) {
          if (!object.Key || object.Size === undefined) throw new Error('R2 对象列表缺少大小或路径');
          result.push({ key: object.Key, size: object.Size });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
        if (page.IsTruncated && !token) throw new Error('R2 分页标记缺失');
      } while (token);
      return result;
    },
    async getIndex() {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket, Key: 'index.json' }));
        if (!result.Body || !result.ETag || (result.ContentLength ?? Infinity) > MAX_INDEX_BYTES) throw new Error('R2 更新索引无效或过大');
        return { data: Buffer.from(await result.Body.transformToByteArray()), etag: result.ETag };
      } catch (error) { if ((error as { name: string }).name === 'NoSuchKey') return null; throw error; }
    },
    async put(Key, Body, options) {
      const result = await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentLength: Body.length,
        ContentMD5: createHash('md5').update(Body).digest('base64'),
        ContentType: Key.endsWith('.json') ? 'application/json' : Key.endsWith('.yml') ? 'application/yaml' : 'application/octet-stream',
        CacheControl: Key.startsWith('releases/') ? 'public, max-age=31536000, immutable' : 'no-store',
        StorageClass: 'STANDARD', Metadata: options.sha512 ? { sha512: options.sha512 } : undefined,
        IfNoneMatch: options.immutable ? '*' : undefined, IfMatch: options.etag,
      }));
      if (!result.ETag) throw new Error(`R2 未确认对象写入：${Key}`);
      return result.ETag;
    },
    async verify(Key, size, sha512) {
      const result = await client.send(new HeadObjectCommand({ Bucket, Key }));
      if (result.ContentLength !== size || result.Metadata?.sha512 !== sha512) throw new Error(`R2 对象校验失败：${Key}`);
    },
    async delete(keys) {
      for (let offset = 0; offset < keys.length; offset += 1000) {
        const result = await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys.slice(offset, offset + 1000).map(Key => ({ Key })) } }));
        if (result.Errors?.length) throw new Error(`R2 清理失败：${result.Errors.map(error => `${error.Key}: ${error.Code}`).join(', ')}`);
      }
    },
  };
}
