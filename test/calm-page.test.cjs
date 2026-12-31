'use strict';
// Typing and the entry point. Uses a stand-in for Playwright's Locator, no browser.
const test = require('node:test');
const assert = require('node:assert');
const { typingPlan, SPEEDS, MAX_TYPING_MS } = require('../scripts/calm-page.cjs');
const { makePage } = require('./helpers.cjs');
const fast = { AGENTIC_HUMAN_SPEED: 'fast' };

test('fill clears, types letter by letter, and never presses a bare Enter', async () => {
  const w = makePage({ env: fast, read: () => ({ tag: 'textarea', editable: true }) });
  await w.locator.fill('Hi\nyo');
  assert.deepEqual(w.log.map(l => l.slice(0, 2)), [['fill', ''], ['type', 'H'], ['type', 'i'], ['press', 'Shift+Enter'], ['type', 'y'], ['type', 'o']]);
  for (const text of ['a\nb', 'a\rb']) {
    const input = makePage({ env: fast, read: () => ({ tag: 'input', type: 'text', editable: true }) });
    await input.locator.fill(text);
    assert.deepEqual(input.log.filter(x => x[0] === 'type').map(x => x[1]), ['a', ' ', 'b']);
    assert.equal(input.log.some(x => x[0] === 'press'), false);
  }
});

test('password fields are refused, date fields are filled directly', async () => {
  const pw = makePage({ read: () => ({ tag: 'input', type: 'password' }) });
  await assert.rejects(pw.locator.fill('x'), /password/);
  assert.equal(pw.log.length, 0);
  const date = makePage({ read: () => ({ tag: 'input', type: 'date' }) });
  await date.locator.fill('2027-01-01');
  assert.deepEqual(date.log[0].slice(0, 2), ['fill', '2027-01-01']);
});

test('Enter needs approval outside search fields', async () => {
  const w = makePage({ read: () => ({ tag: 'textarea', editable: true, submits: true }) });
  await assert.rejects(w.locator.press('Enter'), /said no/);
  const search = makePage({ read: () => ({ tag: 'input', editable: true, submits: true, search: true }) });
  await search.locator.press('Enter');
  assert.equal(search.log.length, 1);
});

test('typing plan keeps the text and stays within the time limit', () => {
  const sum = p => p.reduce((n, s) => n + s.wait, 0);
  const text = 'नमस्ते 👋. Hello!\nBye';
  assert.equal(typingPlan(text, SPEEDS.calm).map(s => (s.newline ? '\n' : s.text)).join(''), text);
  assert.ok(sum(typingPlan('hello', SPEEDS.calm)) >= 250);
  const long = typingPlan('word. '.repeat(3000), SPEEDS.calm);
  assert.ok(sum(long) <= MAX_TYPING_MS + 1);
  assert.ok(long.length <= 3000);
});

test('a seed gives the same path twice, and personalities change the time', async () => {
  const run = async config => { const w = makePage({ config, env: fast, box: { x: 300, y: 200, width: 80, height: 30 }, read: () => ({ visible: 'Inbox' }) }); await w.locator.click(); return w.moves; };
  assert.deepEqual(await run({ seed: 7 }), await run({ seed: 7 }));
  assert.notDeepEqual(await run({ seed: 7 }), await run({ seed: 8 }));
  const speed = personality => makePage({ config: { personality }, env: {} }).layer.speed('payment');
  assert.ok(speed('careful').think > speed('brisk').think);
  assert.ok(makePage({ env: {} }).layer.speed('payment').think > makePage({ env: {} }).layer.speed(null).think, 'slower where something is at stake');
});

test('exports the default function Playwright MCP looks for', () => {
  assert.equal(typeof require('../scripts/calm-page.cjs').default, 'function');
});
