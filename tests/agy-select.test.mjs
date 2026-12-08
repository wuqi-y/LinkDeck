import test from 'node:test';
import assert from 'node:assert/strict';
import { customSelect } from '../frontend/renderers/agy-select.ts';
import { menuDom } from './helpers/menu-dom.mjs';

const options = [{ value: 'one', label: '项目一' }, { value: 'two', label: '项目二' }];

test('project selection keeps its icons and synchronizes the visible label', t => {
  const { document, anchor, menu } = menuDom(t);
  const icon = document.createElement('svg'), label = document.createElement('span');
  anchor.append(icon, label);
  const selected = [];
  const picker = customSelect(anchor, menu, value => selected.push(value));
  picker.setOptions(options, 'one');
  assert.equal(anchor.children[0], icon);
  assert.equal(label.textContent, '项目一');
  anchor.click();
  menu.querySelectorAll('[role="option"]')[1].click();
  assert.equal(label.textContent, '项目二');
  assert.equal(picker.value, 'two');
  assert.deepEqual(selected, ['two']);
  picker.value = 'one';
  assert.equal(label.textContent, '项目一');
});

test('keyboard navigation continues after focus moves from the trigger into the menu', t => {
  const { document, anchor, menu, key } = menuDom(t);
  const picker = customSelect(anchor, menu, () => {});
  picker.setOptions(options, 'one');
  key(anchor, 'ArrowDown');
  const rows = menu.querySelectorAll('[role="option"]');
  assert.equal(document.activeElement, rows[0]);
  key(document.activeElement, 'ArrowDown');
  assert.equal(document.activeElement, rows[1]);
  key(document.activeElement, 'Home');
  assert.equal(document.activeElement, rows[0]);
  key(document.activeElement, 'End');
  assert.equal(document.activeElement, rows[1]);
  key(document.activeElement, 'Enter');
  assert.equal(picker.value, 'two');
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, anchor);
  anchor.click();
  key(document.activeElement, 'Escape');
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, anchor);
  anchor.click();
  key(document.activeElement, 'Tab');
  assert.equal(menu.hidden, true);
});

test('catalog polling preserves an open menu and its keyboard highlight', t => {
  const { document, anchor, menu, key } = menuDom(t);
  const picker = customSelect(anchor, menu, () => {});
  picker.setOptions(options, 'one');
  anchor.click();
  key(document.activeElement, 'ArrowDown');
  const highlighted = document.activeElement;
  picker.setOptions(options.map(option => ({ ...option })), 'one');
  assert.equal(menu.hidden, false);
  assert.equal(document.activeElement, highlighted);
  picker.setOptions([...options, { value: 'three', label: '项目三' }], 'one');
  assert.equal(menu.hidden, false);
  assert.equal(document.activeElement.textContent, '项目二');
  key(document.activeElement, 'Enter');
  assert.equal(picker.value, 'two');
});

const models = [
  { id: 'medium', family: 'Gemini Neon', variant: 'Medium' },
  { id: 'high', family: 'Gemini Neon', variant: 'High' },
  { id: 'claude', family: 'Claude', variant: '', tag: 'New' },
];

test('model families expose their effort choices and return focus after selection', async t => {
  const { modelPicker } = await import('../frontend/renderers/agy-models.ts');
  const { document, anchor, menu, key } = menuDom(t);
  const label = document.createElement('span');
  anchor.append(label);
  const selected = [];
  const picker = modelPicker(anchor, menu, label, () => {}, value => selected.push(value));
  picker.update({ models, selected: 'medium' });
  anchor.click();
  const family = menu.querySelector('[aria-haspopup="menu"]');
  assert.ok(family, 'family should open effort choices instead of repeating an expanded group');
  family.focus();
  key(family, 'ArrowRight');
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true');
  document.activeElement.dispatch('pointerenter', { pointerType: 'mouse' });
  assert.equal(document.activeElement.closest('[role="menu"]').hidden, false);
  key(document.activeElement, 'End');
  key(document.activeElement, 'Enter');
  assert.equal(picker.value, 'high');
  assert.equal(label.textContent, 'Gemini Neon High');
  assert.deepEqual(selected, ['high']);
  assert.equal(document.activeElement, anchor);
  assert.equal(menu.hidden, true);
  anchor.click();
  key(document.activeElement, 'ArrowRight');
  key(document.activeElement, 'Escape');
  assert.equal(menu.hidden, false);
  assert.equal(document.activeElement, menu.querySelector('[aria-haspopup="menu"]'));
  key(document.activeElement, 'Escape');
  assert.equal(menu.hidden, true);
  picker.lock(true);
  anchor.click();
  assert.equal(menu.hidden, true);
});

test('Orchestrator opens planner families and their own thinking levels', async t => {
  const { modelPicker } = await import('../frontend/renderers/agy-models.ts');
  const { document, anchor, menu, key } = menuDom(t);
  const label = document.createElement('span');
  anchor.append(label);
  const selected = [];
  const picker = modelPicker(anchor, menu, label, () => {}, value => selected.push(value));
  const choices = [
    { id: 'neo-medium', planner: 'Gemini 4 Neon', variant: 'Medium' },
    { id: 'neo-xhigh', planner: 'Gemini 4 Neon', variant: 'Extra High' },
    { id: 'carbon-medium', planner: 'Gemini 4 Carbon', variant: 'Medium' },
    { id: 'opus-medium', planner: 'Claude Opus 5.5', variant: 'Medium' },
  ].map(model => ({ ...model, family: 'Orchestrator', tag: '' }));
  picker.update({ models: [...models, ...choices], selected: 'neo-xhigh' });
  anchor.click();
  const orchestrator = document.activeElement;
  assert.match(orchestrator.textContent, /Orchestrator.*Gemini 4 Neon Extra High/);
  key(orchestrator, 'ArrowRight');
  const planners = menu.querySelector('.model-planners');
  assert.equal(planners.hidden, false);
  assert.deepEqual(planners.querySelectorAll('.model-family').map(row => row.querySelector('.model-option-name').textContent),
    ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Claude Opus 5.5']);
  const neon = document.activeElement;
  key(neon, 'ArrowRight');
  const extraHigh = document.activeElement;
  assert.equal(extraHigh.getAttribute('aria-checked'), 'true');
  assert.equal(extraHigh.querySelector('.model-option-name').textContent, 'Extra High');
  key(extraHigh, 'Escape');
  assert.equal(document.activeElement, neon);
  key(neon, 'Escape');
  assert.equal(document.activeElement, orchestrator);

  window.innerWidth = 375;
  orchestrator.dispatch('pointerenter', { pointerType: 'mouse' });
  assert.equal(planners.hidden, true);
  orchestrator.click();
  planners.querySelectorAll('.model-family')[2].click();
  assert.equal(menu.classList.contains('has-child-menu'), true);
  document.activeElement.click();
  assert.deepEqual(selected, ['opus-medium']);
  assert.equal(label.textContent, 'Orchestrator Claude Opus 5.5 Medium');
});
