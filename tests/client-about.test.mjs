import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { AboutPanel } from '../frontend/desktop/AboutPanel.tsx';
import { DesktopPage } from '../frontend/desktop/DesktopPage.tsx';
import { createDesktop } from '../frontend/desktop/store.ts';
import { reactDom } from './helpers/react-dom.mjs';
import { releaseFixture } from './helpers/updates.mjs';

const ok = value => Promise.resolve({ ok: true, value });
function apiFixture() {
  const { release } = releaseFixture(); let listener, github = 0, downloads = 0, checks = 0, installs = 0;
  let state = { status: 'available', currentVersion: '0.1.0', available: release, autoCheck: true, progress: null, lastCheckedAt: null, error: null };
  const api = {
    about: () => ok({ name: 'LinkDeck', version: '0.1.0', platform: 'darwin', arch: 'arm64', githubUrl: 'https://github.com/wuqi-y/LinkDeck', packaged: true }),
    updateState: () => ok(state), releaseHistory: () => ok([{ ...release, notes: '<script>alert(1)</script>\n修复更新' }]),
    checkUpdate: () => { checks++; return ok(state); }, downloadUpdate: () => { downloads++; return ok(state); },
    installUpdate: () => { installs++; return ok(state); }, openGithub: () => { github++; return ok(); },
    setAutoCheckUpdate: value => { state = { ...state, autoCheck: value }; listener(state); return ok(state); },
    onUpdateState: callback => { listener = callback; return () => { listener = null; }; }, ready: () => ok(),
  };
  return { api, counts: () => ({ github, downloads, checks, installs }), listener: () => listener, emit: patch => { state = { ...state, ...patch }; listener(state); } };
}
test('about renders versions safely and actions use restricted IPC with live progress and cleanup', async t => {
  const dom = await reactDom(t), f = apiFixture(); await dom.render(createElement(AboutPanel, { api: f.api }));
  assert.match(dom.document.body.textContent, /macOS · arm64/); assert.equal(dom.document.querySelector('script'), null);
  assert.match(dom.document.querySelector('.about-release-notes').textContent, /<script>/);
  await dom.click('.about-github'); await dom.click('.about-actions .primary');
  assert.deepEqual(f.counts(), { github: 1, downloads: 1, checks: 0, installs: 0 });
  await dom.act(async () => f.emit({ status: 'downloading', progress: { transferred: 5, total: 10 } }));
  assert.equal(dom.document.querySelector('progress').getAttribute('value'), '5');
  assert.equal(dom.document.querySelector('.about-actions button').disabled, true);
  await dom.act(async () => f.emit({ status: 'ready' }));
  await dom.click('.about-actions .primary'); assert.equal(f.counts().installs, 1);
  await dom.act(async () => dom.root.render(null)); assert.equal(f.listener(), null);
});
test('about displays failed history and retries without pretending no releases exist', async t => {
  const dom = await reactDom(t), f = apiFixture(); let fail = true;
  f.api.releaseHistory = () => fail ? Promise.resolve({ ok: false, error: 'HTTP 503' }) : ok([releaseFixture().release]);
  await dom.render(createElement(AboutPanel, { api: f.api }));
  assert.match(dom.document.body.textContent, /HTTP 503/); assert.doesNotMatch(dom.document.body.textContent, /暂无适用于当前系统的已发布版本/);
  fail = false; await dom.click('.about-history button');
  assert.doesNotMatch(dom.document.body.textContent, /HTTP 503/); assert.equal(dom.document.querySelectorAll('.about-release').length, 1);
});
test('about shows a simple current-system empty state without a release error or download action', async t => {
  const dom = await reactDom(t), f = apiFixture();
  f.api.releaseHistory = () => ok([]);
  await dom.render(createElement(AboutPanel, { api: f.api }));
  await dom.act(async () => f.emit({ status: 'unavailable', available: null }));
  assert.match(dom.document.querySelector('.about-details').textContent, /0\.1\.0/);
  assert.match(dom.document.querySelector('.about-updates [role="status"]').textContent, /暂无适用于当前系统的更新/);
  assert.match(dom.document.querySelector('.about-history').textContent, /暂无适用于当前系统的已发布版本/);
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
  assert.equal(dom.document.querySelector('.about-actions .primary'), null);
  assert.equal(dom.document.querySelector('.about-actions button').disabled, false);
  await dom.click('.about-actions button'); assert.equal(f.counts().checks, 1);
});
test('about presents current and disabled updates as normal status while keeping real failures visible', async t => {
  const dom = await reactDom(t), f = apiFixture();
  await dom.render(createElement(AboutPanel, { api: f.api }));
  await dom.act(async () => f.emit({ status: 'current', available: null, lastCheckedAt: Date.now() }));
  assert.match(dom.document.querySelector('.about-updates [role="status"]').textContent, /已是最新版本/);
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
  assert.equal(dom.document.querySelector('.about-actions .primary'), null);
  await dom.act(async () => f.emit({ status: 'disabled', error: '当前为开发模式，请使用正式安装版。' }));
  assert.match(dom.document.querySelector('.about-updates').textContent, /请使用正式安装版/);
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
  assert.equal(dom.document.querySelector('.about-actions button').disabled, true);
  assert.equal(dom.document.querySelector('.about-auto input').disabled, true);
  await dom.act(async () => f.emit({ status: 'error', error: '更新索引签名无效' }));
  assert.match(dom.document.querySelector('[role="alert"]').textContent, /更新索引签名无效/);
  assert.doesNotMatch(dom.document.querySelector('.about-updates [role="status"]').textContent, /已是最新版本/);
  assert.equal(dom.document.querySelector('.about-actions button').disabled, false);
});
test('desktop sidebar opens about without resetting connection drafts', async t => {
  const dom = await reactDom(t), f = apiFixture();
  const host = { deviceId: 'mac', relay: 'offline', bridge: 'offline', detail: '', agents: {}, sessions: [], pluginReports: [], config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', tokenConfigured: true, projectIds: [], pluginIds: [], codexProjectIds: [] } };
  Object.assign(f.api, { getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([]), codexSharedMode: () => ok({ status: 'disabled', detail: '' }), sessionsEnabled: () => ok(false), onState: () => () => {} });
  const client = createDesktop(f.api);
  await dom.render(createElement(MemoryRouter, null, createElement(DesktopPage, { client })));
  await dom.act(async () => client.store.setState({ name: 'Unsaved name', token: 'unsaved-token' }));
  await dom.click('#tab-about');
  assert.equal(dom.document.getElementById('panel-about').hidden, false);
  assert.equal(dom.document.getElementById('panel-overview').hidden, true);
  assert.equal(client.store.getState().name, 'Unsaved name'); assert.equal(client.store.getState().token, 'unsaved-token');
  await dom.click('#tab-overview'); assert.equal(f.listener(), null);
});
