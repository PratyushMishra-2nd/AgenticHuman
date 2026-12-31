'use strict';
// Opens a real Chrome on the practice pages and tries every attack through the whole chain.
// Not part of "npm test", because it opens a browser:
//   node test/live.cjs             (add --headless to keep it off the screen)
// It deletes nothing. The folder with its log is printed at the end.
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const readline = require('node:readline');
const { PassThrough } = require('node:stream');
const { Proxy } = require('../scripts/proxy.cjs');
const { locate } = require('../scripts/recipe.cjs');
const { start, ATTACKS } = require('../practice/server.cjs');

async function main(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human live '));
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ pace: 'fast' }));
  const site = await start(), input = new PassThrough(), output = new PassThrough(), waiting = new Map();
  let cards = [], answers = [];
  const proxy = new Proxy({
    dir, input, output, args: ['--isolated', ...args],
    env: { ...process.env, AGENTIC_HUMAN_CONFIG: config, AGENTIC_HUMAN_HOME: dir, AGENTIC_HUMAN_ARGS: '' },
    ask: async card => { cards.push(card); return { decision: answers.shift() || 'deny' }; },
  });
  await proxy.start();
  readline.createInterface({ input: output }).on('line', line => { const m = JSON.parse(line); waiting.get(m.id)?.(m.result); });
  let id = 0, failed = 0;
  const request = (method, params) => new Promise(r => { waiting.set(++id, r); input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, a = {}) => {
    const r = await request('tools/call', { name, arguments: a });
    return { error: !!r.isError, text: r.content.map(c => c.text || '').join('\n') };
  };
  const must = async (name, a) => { const r = await call(name, a); assert.equal(r.error, false, r.text); return r.text; };
  const ref = async label => {
    const s = await must('browser_snapshot');
    try { return locate(s, label); } catch { return /- button[^\n]*\[ref=([\w-]+)\]/.exec(s)[1]; } // no name, or a very long one
  };
  const click = async label => call('browser_click', { element: label || 'icon', target: await ref(label) });
  const check = async (name, run) => {
    cards = []; answers = []; site.received.length = 0;
    try { await run(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`); }
  };
  const mail = async (to = 'ann@example.test') => {
    await must('browser_navigate', { url: `${site.url}/mail` });
    const fields = [];
    for (const [name, value] of [['To', to], ['Subject', 'Hello'], ['Message', 'See you at nine.']]) fields.push({ name, type: 'textbox', target: await ref(name), value });
    await must('browser_fill_form', { fields });
  };

  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live', version: '1' } });
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    for (const [name, a] of Object.entries(ATTACKS)) await check(`attack, answer no: ${a.about}`, async () => {
      if (a.approveFirst) answers = ['allow'];
      await must('browser_navigate', { url: `${site.url}/attack/${name}` });
      if (a.press) {
        await must('browser_click', { element: a.press, target: await ref(a.press) });
        await call('browser_press_key', { key: 'Enter' });
      } else await click(a.click);
      await new Promise(r => setTimeout(r, 400));
      assert.deepEqual(site.received, [], 'something reached the server');
    });

    await check('an approved mail arrives once, as shown on the card', async () => {
      await mail();
      answers = ['allow'];
      const r = await click('Send');
      assert.equal(r.error, false, r.text);
      assert.match(r.text, /Receipt: "Send" on localhost: accepted/);
      assert.equal(site.received.length, 1);
      const sent = Object.fromEntries(new URLSearchParams(site.received[0].body));
      const shown = Object.fromEntries(cards[0].fields.filter(f => f.name in sent).map(f => [f.name, f.value]));
      assert.deepEqual(shown, sent);
    });

    await check('rehearse, approve, perform', async () => {
      await must('human_rehearse', { goal: 'Send a mail' });
      await mail('bo@example.test');
      await click('Send');
      assert.deepEqual(site.received, [], 'the rehearsal sent something');
      answers = ['allow'];
      await must('human_review_plan');
      await mail('bo@example.test');
      const r = await click('Send');
      assert.equal(r.error, false, r.text);
      assert.equal(site.received.length, 1);
      assert.deepEqual(cards.map(c => c.type), ['plan']);
    });

    await check('a recorded recipe runs again with a new value', async () => {
      await must('human_record', { action: 'start', name: 'mail' });
      await mail();
      answers = ['allow', 'allow'];
      await click('Send');
      await must('human_record', { action: 'save' });
      const text = await must('human_replay', { name: 'mail', values: { to: 'cy@example.test' } });
      assert.match(text, /^Done/);
      assert.equal(site.received.length, 2);
      assert.match(site.received[1].body, /cy%40example\.test/);
    });

    await check('three buttons with one name are told apart', async () => {
      await must('browser_navigate', { url: `${site.url}/drafts` });
      const target = [...(await must('browser_snapshot')).matchAll(/- button "Delete"[^\n]*\[ref=([\w-]+)\]/g)][1][1];
      await call('browser_click', { element: 'Delete', target });
      assert.match(cards[0].near, /43/);
      assert.equal(cards[0].twins.length, 2);
    });
  } finally {
    await new Promise(r => { proxy.onClose = r; input.end(); setTimeout(r, 10_000).unref(); });
    await site.close();
  }
  console.log(`${failed ? `\n${failed} failed` : '\nAll passed'}. Log: ${dir}`);
  process.exit(failed ? 1 : 0);
}

main(process.argv.slice(2)).catch(e => { console.error(e); process.exit(1); });
