import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';
import { TerminalView } from '../frontend/terminal/TerminalView.tsx';
import { AntigravityView } from '../frontend/antigravity/AntigravityView.tsx';
import { DesktopView } from '../frontend/desktop/DesktopView.tsx';
// Compare the complete element tree, visible copy and accessibility/control
// attributes against the preserved pre-migration UI. Scripts/head are excluded.
function structure(element) {
  const attrs = [...element.attributes].filter(a => !['value'].includes(a.name)).map(a => [a.name.toLowerCase(), a.value]).sort(([a], [b]) => a.localeCompare(b));
  const children = [...element.childNodes].flatMap(node => node.nodeType === 1 ? [structure(node)] : node.nodeType === 3 && node.textContent.trim() ? [node.textContent.replace(/\s+/g, ' ').trim()] : []);
  return { tag: element.tagName.toLowerCase(), attrs, children };
}
for (const [name, View] of [['terminal', TerminalView], ['antigravity', AntigravityView], ['desktop', DesktopView]]) {
  test(`${name} React skeleton preserves existing element order, classes, labels and controls`, async () => {
    const baseline = parseHTML(await readFile(new URL(`./fixtures/layout/${name}.html`, import.meta.url), 'utf8')).document;
    const actual = parseHTML('<html><body>' + renderToStaticMarkup(createElement(View)) + '</body></html>').document;
    const expected = [...baseline.body.children].filter(el => el.tagName !== 'SCRIPT').map(structure);
    assert.deepEqual([...actual.body.children].map(structure), expected);
  });
}
