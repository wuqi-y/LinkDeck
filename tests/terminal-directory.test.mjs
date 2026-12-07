import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { reactDom } from './helpers/react-dom.mjs';
import { TerminalDirectory, directoryGroups, directoryRows } from '../frontend/terminal/Directory.tsx';
import { validateSessions } from '../shared/protocol.ts';

const now = Date.now();
const pane = (id, tab, extra = {}) => ({ id, window: '1', tab, title: '-zsh', tabTitle: `tab${tab}`, cwd: `/Users/me/code/p${tab}`, ...extra });
const device = { id: 'mac', name: 'Mac', status: 'ready', detail: '', sessions: [
  pane('a', '1', { activeAt: now - 3_600_000 }), pane('b', '2'), pane('c', '2', { activeAt: now - 5_000 }), pane('d', '3'),
] };

test('tabs are ordered by their most recent pane while panes keep their split order', () => {
  const groups = directoryGroups(device, '');
  assert.deepEqual(groups.map(g => [g.key, g.panes.map(p => `${p.session.id}${p.pane}`)]), [['1/2', ['b1', 'c2']], ['1/1', ['a1']], ['1/3', ['d1']]]);
  // Filtering keeps the pane numbers of the full tab.
  assert.deepEqual(directoryGroups({ ...device, sessions: device.sessions.map(s => s.id === 'c' ? { ...s, title: 'claude' } : s) }, 'claude')[0].panes.map(p => p.pane), [2]);
  assert.deepEqual(directoryRows([device], '').map(r => r.session.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(validateSessions([{ ...pane('x', '1'), activeAt: 5 }])[0].activeAt, 5);
  assert.throws(() => validateSessions([{ ...pane('x', '1'), activeAt: -1 }]), /活动时间/);
});

test('a lone pane is shown as its tab; split tabs get a heading with their panes', async t => {
  const dom = await reactDom(t);
  await dom.render(createElement(TerminalDirectory, { devices: [device], query: '', selected: null, select() {} }));
  const items = [...dom.document.querySelectorAll('.session-item')];
  assert.deepEqual(items.map(i => i.querySelector('strong').textContent), ['-zsh', '-zsh', 'tab1', 'tab3']);
  assert.deepEqual([...dom.document.querySelectorAll('.tab-heading .tab-title')].map(h => h.textContent), ['tab2']);
  assert.match(dom.document.querySelector('.tab-heading .tab-meta').textContent, /2 个分屏/);
  assert.equal(items[1].querySelector('.session-time').textContent, '活跃');
  assert.equal(items[2].querySelector('.session-time').textContent, '1h');
  assert.equal(items[2].querySelector('.path').textContent, '-zsh · ~/code/p1');
  assert.deepEqual(items.map(i => i.querySelector('.session-hotkey')?.textContent), ['⌥1', '⌥2', '⌥3', '⌥4']);
});

test('home folders are shortened on macOS and Windows', async () => {
  const { shortPath } = await import('../frontend/terminal/Directory.tsx');
  assert.equal(shortPath('/Users/me/code'), '~/code');
  assert.equal(shortPath('C:\\Users\\me\\code'), '~\\code');
  assert.equal(shortPath('c:\\Users\\me'), '~');
  assert.equal(shortPath('D:\\Work'), 'D:\\Work');
  assert.equal(shortPath(''), '目录未上报');
});
