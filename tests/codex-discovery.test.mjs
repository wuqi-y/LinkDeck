import test from 'node:test';
import assert from 'node:assert/strict';
import { detectCodexEndpoint } from '../client/codex/discovery.ts';
import { localCodexUrl } from '../shared/codex.ts';

test('explicit local endpoints are validated and probed without scanning or starting CLI processes', async () => {
  const checked = [];
  for (const endpoint of ['ws://127.0.0.1:4999', 'ws://[::1]:4999/rpc', 'unix://', 'unix:///tmp/codex.sock']) {
    const result = await detectCodexEndpoint({ endpoint, probe: async value => checked.push(value) });
    assert.equal(result.endpoint, localCodexUrl(endpoint));
    assert.equal(checked.at(-1), result.endpoint);
  }
});

test('a missing or incompatible shared service fails without falling back to an independent process', async () => {
  const checked = [];
  await assert.rejects(detectCodexEndpoint({ endpoint: '', probe: async value => { checked.push(value); throw new Error('not connected to desktop'); } }), /not connected to desktop/);
  assert.deepEqual(checked, ['unix://']);
});

test('remote hosts, query tokens and malformed Unix endpoints cannot become desktop endpoints', async () => {
  for (const endpoint of ['ws://example.com:4999', 'unix://relative', 'unix:///tmp/codex.sock?token=secret', 'unix:///tmp/codex.sock#part', 'unix:///tmp/\nfile']) {
    await assert.rejects(detectCodexEndpoint({ endpoint, probe: async () => { assert.fail('invalid endpoint must not connect'); } }));
  }
});
