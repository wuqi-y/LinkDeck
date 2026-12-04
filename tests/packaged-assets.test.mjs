import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { packagedAssets } from '../server/assets.ts';

test('release manifests map only explicit public paths inside the package', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'release-assets-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = pathToFileURL(directory + '/');
  const write = entries => writeFile(new URL('manifest.json', root), JSON.stringify(entries));
  await write([['/file-frame', 'text/html'], ['/pdfjs/fonts/font.ttf', 'application/octet-stream']]);
  const assets = await packagedAssets(root);
  assert.deepEqual(assets.get('/file-frame'), [new URL('file-frame', root).href, 'text/html']);
  assert.equal(assets.size, 2);
  for (const route of ['/../.env', '//host/secret', '/%2e%2e/secret', '/.env', '/manifest.json', '/app.js.map', '/a\\b']) {
    await write([[route, 'text/plain']]);
    await assert.rejects(packagedAssets(root), /无效/, route);
  }
  for (const manifest of [{}, [['/style.css', 'text/css'], ['/style.css', 'text/css']], [['/x', 'text/html\r\nInjected: yes']]]) {
    await write(manifest);
    await assert.rejects(packagedAssets(root), /无效/);
  }
  await rm(new URL('manifest.json', root));
  await assert.rejects(packagedAssets(root), { code: 'ENOENT' });
});
