'use strict';
// Automation mode through the whole chain, in the real stealth Chromium. Local pages and a local
// stand-in for the CAPTCHA provider, so nothing is paid. Not part of "npm test", because it opens a browser:
//   node test/live-automation.cjs            (add --show to see the window)
const assert = require('node:assert');
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const readline = require('node:readline');
const { PassThrough } = require('node:stream');

const PAGE = `<!doctype html><title>Join</title><h1>Join</h1><form id="f" action="/join" method="post"><input name="email" aria-label="Email" value="a@x.test">
<div class="g-recaptcha" data-sitekey="site-key" data-callback="done"><textarea name="g-recaptcha-response" style="display:none"></textarea></div></form>
<p id="wd"></p><script>wd.textContent = 'webdriver ' + navigator.webdriver; function done() { f.submit(); }</script>`;
const TOKEN = `03A${'x'.repeat(300)}`;

async function main(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human automation ')), file = path.join(dir, 'config.json');
  const received = [];
  const site = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => (body += d)).on('end', () => {
      if (req.method === 'POST') received.push(body);
      res.writeHead(200, { 'content-type': 'text/html' }).end(req.method === 'POST' ? '<h1>Joined</h1>' : PAGE);
    });
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${site.address().port}/`;
  // Answers in place of the provider, inside the browser's process only.
  const preload = path.join(dir, 'provider.cjs');
  fs.writeFileSync(preload, `const p = require(${JSON.stringify(path.join(__dirname, '../src/stealth/src/providers.js'))}); p.requestToken = async () => ${JSON.stringify(TOKEN)};`);
  fs.writeFileSync(file, JSON.stringify({ automationMode: true, captchaProvider: 'capsolver', captchaApiKey: 'not-a-real-key', headless: args.includes('--show') ? 'false' : 'new', pace: 'fast' }));

  const { Proxy, stealthCommand } = require('../scripts/proxy.cjs');
  const input = new PassThrough(), output = new PassThrough(), waiting = new Map(), cards = [], answers = [];
  const [command, base] = stealthCommand();
  const proxy = new Proxy({ dir, input, output, command: [command, ['--require', preload, ...base]],
    env: { ...process.env, AGENTIC_HUMAN_CONFIG: file, AGENTIC_HUMAN_HOME: dir, AGENTIC_HUMAN_ARGS: '' },
    ask: async card => { cards.push({ ...card, received: received.length }); return { decision: answers.shift() || 'deny' }; } });
  await proxy.start();
  readline.createInterface({ input: output }).on('line', line => { const m = JSON.parse(line); waiting.get(m.id)?.(m.result); });
  let id = 0;
  const request = (method, params) => new Promise(r => { waiting.set(++id, r); input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, a = {}) => { const r = await request('tools/call', { name, arguments: a }); return { text: r.content.map(c => c.text).join('\n'), isError: !!r.isError }; };
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live', version: '1' } });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  let failed = 0;
  const check = async (name, run) => { try { await run(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); } };
  await check('the stealth browser opens the page and does not report webdriver', async () => {
    const r = await call('browser_navigate', { url });
    assert.ok(!r.isError, r.text);
    assert.match((await call('browser_snapshot')).text, /webdriver (?:false|undefined)/);
  });
  await check('a no: the form is not sent', async () => {
    const r = await call('human_takeover', { message: 'CAPTCHA', captcha: true });
    assert.match(r.text, /said no/);
    assert.equal(received.length, 0);
  });
  await check('a yes: the form is sent once, after the card', async () => {
    answers.push('allow');
    const r = await call('human_takeover', { message: 'CAPTCHA', captcha: true });
    assert.ok(!r.isError, r.text);
    assert.equal(cards.at(-1).received, 0);
    assert.equal(received.length, 1);
    assert.ok(received[0].includes(TOKEN));
  });
  await check('closing ends the browser, and the next step opens a new one', async () => {
    assert.ok(!(await call('browser_close')).isError);
    const r = await call('browser_navigate', { url });
    assert.ok(!r.isError, r.text);
    assert.match((await call('browser_snapshot')).text, /webdriver (?:false|undefined)/);
  });
  await check('the log holds both attempts, and no key or token', async () => {
    const log = fs.readFileSync(proxy.gate.journal.file, 'utf8');
    assert.equal(log.split('"type":"captcha"').length - 1, 2);
    assert.ok(!log.includes(TOKEN) && !log.includes('not-a-real-key'));
  });
  await new Promise(r => { proxy.onClose = r; input.end(); });
  site.close();
  console.log(`${failed ? `\n${failed} failed` : '\nAll passed'}. Files: ${dir}`);
  process.exit(failed ? 1 : 0);
}
main(process.argv.slice(2)).catch(e => { console.error(e); process.exit(1); });
