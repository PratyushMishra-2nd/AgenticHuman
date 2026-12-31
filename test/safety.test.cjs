'use strict';
// Each test is a way past an earlier version. None may work again.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const { makeGate, makePage, facts, form, tempDir } = require('./helpers.cjs');
const { riskOf, isSubmitKey } = require('../scripts/risk.cjs');
const { isAllowedUrl } = require('../scripts/settings.cjs');

test('approving one button does not approve another', async () => {
  const w = makePage({ gate: makeGate({ answers: ['allow', 'deny'] }), read: () => ({ visible: 'Delete account' }) });
  w.gate.begin({ element: 'Share' });
  await w.locator.click();
  assert.match(w.cards[0].title, /Delete account/, 'the card shows the real button, not the claim');
  assert.equal(w.cards[0].claim, 'Share');
  await assert.rejects(w.locator.click(), /said no|less than 10s/);
  assert.equal(w.log.length, 1, 'an approval works once');
});

test('a label that changes after the approval is not clicked', async () => {
  let label = 'Next';
  const w = makePage({ gate: makeGate({ answers: ['allow'] }), read: () => ({ visible: label }), onMove: () => { label = 'Pay now'; } });
  await assert.rejects(w.locator.click(), /page changed/);
  label = 'Send';
  const v = makePage({ gate: makeGate({ answers: ['allow'] }), read: () => ({ visible: label, form: form({ to: label === 'Send' ? 'a@x.test' : 'b@x.test' }) }), onMove: () => { label = 'Send '; } });
  await assert.rejects(v.locator.click(), /page changed/, 'a changed recipient counts too');
  assert.equal(w.log.length + v.log.length, 0);
});

test('a counter that ticks on a harmless button does not stop the click', async () => {
  let n = 0;
  const w = makePage({ read: () => ({ visible: `Refresh (${n++})` }) });
  await w.locator.click();
  assert.equal(w.log.length, 1);
});

test('hidden names, long labels, unnamed buttons and other alphabets are seen', async () => {
  const cases = [
    { visible: 'Pay $4,999 now', name: 'Next' },
    { visible: `${'Continue with the plan for your household and all of its members, '.repeat(2)}Pay now` },
    { submits: true, form: form({ a: '1' }) },
    { visible: 'Continue', submits: true, form: form({ a: '1' }) },
    { visible: 'Continue', payment: true },
  ];
  for (const c of cases) {
    const { gate, cards } = makeGate();
    assert.equal((await gate.checkAction(facts(c))).ok, false, JSON.stringify(c).slice(0, 60));
    assert.equal(cards.length, 1);
  }
  const { gate, cards } = makeGate();
  await gate.checkAction(facts(cases[0]));
  assert.equal(cards[0].mislabelled, true);
  for (const l of ['Complete order', 'Book flight', 'Close account', 'Cancel subscription', 'Enviar', 'Bezahlen', 'S\u0435nd', 'Se\u200bnd', 'Archive', 'भेजें', '支付'])
    assert.ok(riskOf(l), l);
  for (const l of ['Inbox', 'Sent', 'Sign in', 'Next page', 'Compose', 'Messages']) assert.equal(riskOf(l), null, l);
});

test('buttons that are one plain verb are asked about, menu entries are not', () => {
  const { riskOf } = require('../scripts/risk.cjs');
  assert.deepEqual(['Post', 'Book', 'Release', 'Message'].map(riskOf), ['message', 'payment', 'commit', 'message']);
  for (const label of ['Posts', 'Messages', 'Books', 'Sent', 'Order history', 'Sign in']) assert.equal(riskOf(label), null, label);
});

test('every spelling of Enter is Enter', async () => {
  for (const key of ['Enter', 'NumpadEnter', '\r', '\n', 'Control+\r']) assert.ok(isSubmitKey(key), JSON.stringify(key));
  const { gate } = makeGate();
  assert.equal((await gate.checkTool('browser_press_key', { key: '\r' })).input.key, 'Enter');
  const w = makePage({ read: () => ({ tag: 'textarea', editable: true, submits: true }) });
  for (const key of ['Enter', '\r']) await assert.rejects(w.locator.press(key), /said no/);
  await w.locator.press('Shift+Enter');
  await w.locator.press('a');
  assert.deepEqual(w.log.map(l => l[1]), ['Shift+Enter', 'a']);
});

test('Enter and Space on a button count as a click on it', async () => {
  const w = makePage({ read: () => ({ visible: 'Delete forever' }) });
  for (const key of ['Enter', 'Space', ' ']) await assert.rejects(w.locator.press(key), /said no/);
  assert.equal(w.log.length, 0);
});

test('unknown tools, page tools and scripts do not run by themselves', async () => {
  const { gate, cards } = makeGate();
  for (const name of ['webmcp_place_order', 'browser_run_code_unsafe', 'browser_mouse_click_xy', 'browser_some_future_tool', 'browser_cookie_get', 'browser_route'])
    assert.equal((await gate.checkTool(name, {})).ok, false, name);
  assert.equal(cards.length, 0, 'refused without asking');
  assert.equal((await gate.checkTool('browser_webmcp_call', { name: 'pay' })).ok, false);
  assert.equal((await gate.checkTool('browser_evaluate', { function: '() => 1' })).ok, false);
  assert.equal(cards.length, 2);
});

test('ticking "I agree" and dropping on the bin are asked', async () => {
  const w = makePage({ read: () => ({ tag: 'input', type: 'checkbox', visible: 'I agree to the terms' }) });
  await assert.rejects(w.locator.check(), /said no/);
  const d = makePage({ read: ({ action }) => (action === 'drag' ? { visible: 'Trash' } : { visible: 'Invoice' }) });
  await assert.rejects(d.locator.dragTo(d.locator), /said no/);
});

test('data: pages are closed', () => {
  assert.equal(isAllowedUrl('data:text/html,<img src="https://evil.test/?q=1">'), false);
});

test('the agent cannot press the pause key, and pausing holds everything', async () => {
  const { gate } = makeGate();
  assert.equal((await gate.checkTool('browser_press_key', { key: 'F9' })).ok, false);
  const w = makePage({ read: () => ({ visible: 'Inbox' }) });
  await assert.rejects(w.locator.press('F9'), /belong to the user/);
  w.gate.setPaused(true);
  let done = false;
  const click = w.locator.click().then(() => { done = true; });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(done, false);
  w.gate.setPaused(false);
  await click;
  w.gate.stop();
  await assert.rejects(w.locator.click(), /stopped the agent/);
});

test('nobody to ask means no', async () => {
  const { gate } = makeGate({ ask: null });
  assert.match((await gate.checkAction(facts({ visible: 'Send' }))).reason, /Nobody could be asked/);
  const failing = makeGate({ ask: async () => { throw new Error('closed'); } });
  assert.equal((await failing.gate.checkAction(facts({ visible: 'Send' }))).ok, false);
});

test('counts from sessions that run at once are not lost', async () => {
  const dir = tempDir();
  const code = `const {HumanBehaviorScheduler:S}=require(${JSON.stringify(path.join(__dirname, '../scripts/scheduler.cjs'))});
    const s=new S({file:process.argv[1],ignoreHours:true});for(let i=0;i<10;i++)s.record('message',{host:'a.test',key:process.pid+'-'+i})`;
  await Promise.all([1, 2, 3, 4].map(() => new Promise((ok, bad) =>
    spawn(process.execPath, ['-e', code, path.join(dir, 's.json')], { stdio: 'inherit' }).on('close', c => (c ? bad(new Error(`exit ${c}`)) : ok())))));
  const counts = JSON.parse(fs.readFileSync(path.join(dir, 's.json'), 'utf8')).counts;
  assert.equal(Object.values(counts)[0].message, 40);
});
