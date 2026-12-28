'use strict';
// Uses a stand-in for Playwright's Locator. No browser is opened.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { patch, typingPlan, SPEEDS, MAX_TYPING_MS } = require('../scripts/calm-page.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calm-'));
const file = path.join(dir, 'approval.json');
process.env.AGENTIC_HUMAN_STATE = file;
process.env.AGENTIC_HUMAN_SPEED = 'fast';
const asked = v => fs.writeFileSync(file, JSON.stringify({ asked: v }));
test.after(() => fs.rmSync(dir, { recursive: true }));

const page = { isClosed: () => false, evaluate: async () => {}, mouse: { move: async () => {} } };
function makeLocator(info) {
  const log = [];
  class Locator {
    page() { return page; }
    async evaluate() { return { tag: 'button', type: 'text', label: '', search: '', ...info }; }
    async scrollIntoViewIfNeeded() {}
    async boundingBox() { return { x: 0, y: 0, width: 10, height: 10 }; }
  }
  for (const n of ['click', 'dblclick', 'hover', 'setChecked', 'selectOption', 'fill', 'type', 'press'])
    Locator.prototype[n] = async function (...a) { log.push([n, a[0]]); };
  patch(Locator.prototype);
  return [new Locator(), log];
}

test('a risky button is refused unless the user was asked', async () => {
  const [l, log] = makeLocator({ label: 'Send' });
  asked(false);
  await assert.rejects(l.click(), /approval/);
  fs.rmSync(file);
  await assert.rejects(l.click(), /approval/);
  assert.equal(log.length, 0);
  asked(true);
  await l.click();
  assert.deepEqual(log.map(x => x[0]), ['click']);
});

test('fill clears, types letter by letter, and never presses a bare Enter', async () => {
  const [l, log] = makeLocator({ tag: 'textarea' });
  await l.fill('Hi\nyo');
  assert.deepEqual(log, [['fill', ''], ['type', 'H'], ['type', 'i'], ['press', 'Shift+Enter'], ['type', 'y'], ['type', 'o']]);
  const [input, log2] = makeLocator({ tag: 'input' });
  await input.fill('a\nb');
  assert.equal(log2.some(x => x[0] === 'press'), false);
});

test('password fields are refused, date fields are filled directly', async () => {
  const [pw, log] = makeLocator({ tag: 'input', type: 'password' });
  await assert.rejects(pw.fill('x'), /password/);
  assert.equal(log.length, 0);
  const [date, log2] = makeLocator({ tag: 'input', type: 'date' });
  await date.fill('2027-01-01');
  assert.deepEqual(log2, [['fill', '2027-01-01']]);
});

test('Enter needs approval outside search fields', async () => {
  asked(false);
  await assert.rejects(makeLocator({ tag: 'textarea' })[0].press('Enter'), /approval/);
  await makeLocator({ tag: 'input', search: true })[0].press('Enter');
});

test('typing plan keeps the text and stays within the time limit', () => {
  const sum = p => p.reduce((n, s) => n + s.wait, 0);
  const text = 'नमस्ते 👋. Hello!\nBye';
  assert.equal(typingPlan(text, SPEEDS.calm).map(s => (s.newline ? '\n' : s.text)).join(''), text);
  assert.ok(sum(typingPlan('hello', SPEEDS.calm)) >= 400);
  const long = typingPlan('word. '.repeat(3000), SPEEDS.calm);
  assert.ok(sum(long) <= MAX_TYPING_MS + 1);
  assert.ok(long.length <= 3000);
});

test('exports the default function Playwright MCP looks for', () => {
  assert.equal(typeof require('../scripts/calm-page.cjs').default, 'function');
});
