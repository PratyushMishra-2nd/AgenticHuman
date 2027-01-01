'use strict';
// Automation mode, with stand-ins for the browser and the CAPTCHA provider. Nothing is opened or paid.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { PassThrough } = require('node:stream');
const readline = require('node:readline');
const { JSDOM } = require('jsdom');
const { Proxy, playwrightCommand, stealthCommand } = require('../scripts/proxy.cjs');
const { Policy, automation } = require('../scripts/policy.cjs');
const { launchBrowser, closeForReal } = require('../scripts/stealth-server.cjs');
const { defaultSolver, TOKEN_LIFE_MS } = require('../scripts/captcha.cjs');
const { injectToken } = require('../src/stealth/src/token-injector');
const { mask } = require('../scripts/requests.cjs');
const { tempDir, makeGate, makePage, facts, form } = require('./helpers.cjs');

const KEY = 'secret-provider-key', TOKEN = `03A${'x'.repeat(400)}`;
const ON = { automationMode: true, captchaProvider: 'capsolver', captchaApiKey: KEY };

/** A gate and page layer joined the way the proxy joins them, with a stand-in provider. */
function setup({ config = ON, answers = ['allow'], result = { ok: true, type: 'turnstile', token: TOKEN }, callback = true, detected = { type: 'turnstile', siteKey: 'k', callbackName: 'done' }, solver } = {}) {
  const order = [];
  const g = makeGate({ config });
  const left = [...answers];
  g.gate.askUser = async card => { order.push(`ask ${card.type}`); g.cards.push(card); return { decision: left.shift() || 'deny' }; };
  const p = makePage({ gate: g });
  p.layer.solver = {
    detectCaptcha: async () => { order.push('detect'); return detected; },
    solveCaptcha: async o => { order.push('solve'); p.options = o; if (result instanceof Error) throw result; return result; },
    hasCallback: async () => callback,
    callbackFacts: async () => facts({ tag: 'div', form: form({ email: 'a@x.test', 'cf-turnstile-response': TOKEN }) }),
    fireCallback: async (_, pending) => { order.push('fire'); p.pending = pending; return true; },
    ...solver,
  };
  g.gate.solver = () => p.layer.solveCaptcha(p.page);
  return Object.assign(p, { order });
}
const attempts = s => s.events().filter(e => e.type === 'captcha').map(e => e.attempt);

/* ---------- starting the browser ---------- */

/** Starts the real server. It opens its browser at the first browser call, so none opens here. */
async function startServer(config, args = []) {
  const dir = tempDir(), file = path.join(dir, 'config.json'), input = new PassThrough(), output = new PassThrough();
  fs.writeFileSync(file, JSON.stringify(config));
  const proxy = new Proxy({ dir, input, output, args, open: () => {}, env: { ...process.env, AGENTIC_HUMAN_CONFIG: file, AGENTIC_HUMAN_ARGS: '' } });
  const waiting = new Map();
  await proxy.start();
  readline.createInterface({ input: output }).on('line', line => { const m = JSON.parse(line); waiting.get(m.id)?.(m.result); });
  const request = (id, method, params) => new Promise(r => { waiting.set(id, r); input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const closed = new Promise(r => { proxy.onClose = r; });
  await Promise.race([request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }), closed.then(c => { throw new Error(`exited with ${c}`); })]);
  const { tools } = await request(2, 'tools/list', {});
  input.end();
  await closed;
  return { proxy, tools: tools.map(t => t.name) };
}

test('by default the browser starts exactly as before', async () => {
  const { proxy, tools } = await startServer({});
  const [command, base] = playwrightCommand();
  assert.deepEqual(proxy.server.spawnargs.slice(0, 1 + base.length), [command, ...base]);
  assert.ok(!proxy.server.spawnargs.some(a => /stealth/.test(path.basename(a))));
  assert.equal(proxy.gate.windowless, false);
  assert.ok(tools.includes('browser_click'));
});

test('automation mode starts the stealth server, which offers the same tools behind the same page layer', async () => {
  const plain = await startServer({}), { proxy, tools } = await startServer(ON);
  const [command, base] = stealthCommand();
  assert.deepEqual(proxy.server.spawnargs.slice(0, 2), [command, ...base]);
  assert.match(proxy.server.spawnargs.join(' '), /--init-page \S.*calm-page\.cjs/);
  assert.deepEqual(tools, plain.tools);
  assert.equal(proxy.gate.windowless, true);
});

test('the stealth launcher gets the settings and its result is passed on', async () => {
  const proxy = { server: 'http://p.test:1', username: 'u', password: 'p' }, launched = { browser: {}, context: {}, page: {} };
  let given;
  const policy = new Policy({ env: {}, config: { automationMode: true, headless: 'false', proxy } });
  assert.equal(await launchBrowser({ policy, launch: async o => { given = o; return launched; } }), launched);
  assert.deepEqual(given, { stealth: true, headless: 'false', proxy });
});

/* ---------- settings ---------- */

test('settings are off by default, checked, and filled in from the environment', () => {
  const rules = new Policy({ env: {}, config: {} }).rules;
  assert.deepEqual(automation(rules, {}), { on: false, provider: 'none', apiKey: '', proxy: null, headless: 'new' });
  const env = { CAPTCHA_PROVIDER: '2captcha', CAPTCHA_API_KEY: 'e', HEADLESS: 'false', PROXY_SERVER: 'http://p' };
  assert.deepEqual(automation(rules, env), { on: false, provider: '2captcha', apiKey: 'e', proxy: { server: 'http://p', username: undefined, password: undefined }, headless: 'false' });
  assert.equal(automation({ ...rules, captchaProvider: 'capsolver' }, env).provider, 'capsolver');
  for (const bad of [{ automationMode: 'true' }, { captchaProvider: 'x' }, { headless: true }, { proxy: { password: 'hunter2' } }])
    assert.throws(() => new Policy({ config: bad }), e => !/hunter2/.test(e.message));
});

test('config set and doctor --verbose never print the key', () => {
  const dir = tempDir(), cli = path.join(__dirname, '../scripts/cli.cjs');
  const env = { ...process.env, AGENTIC_HUMAN_HOME: dir, AGENTIC_HUMAN_CONFIG: '', CAPTCHA_API_KEY: '', CAPTCHA_PROVIDER: '', HEADLESS: '', PROXY_SERVER: '' };
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', stdio: 'pipe' });
  assert.match(run('doctor', '--verbose'), /automationMode: false[\s\S]*Stealth launcher: loaded[\s\S]*provider: not set[\s\S]*key: not set/);
  assert.ok(!/automationMode/.test(run('doctor')));
  const out = [run('config', 'set', 'automationMode', 'true'), run('config', 'set', 'captchaProvider', 'capsolver'), run('config', 'set', 'captchaApiKey', KEY), run('doctor', '--verbose')].join('');
  assert.match(out, /captchaApiKey: set \(hidden\)[\s\S]*automationMode: true[\s\S]*provider: set[\s\S]*key: set/);
  assert.ok(!out.includes(KEY));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), ON);
  for (const bad of [['automationMode', 'yes'], ['captchaProvider', 'x'], ['writeGuard', 'off']]) assert.throws(() => run('config', 'set', ...bad));
});

/* ---------- solving ---------- */

test('no callback runs before the user approves it', async () => {
  const s = setup();
  const r = await s.gate.takeover('CAPTCHA', { captcha: true });
  assert.equal(r.ok, true);
  assert.deepEqual(s.order, ['detect', 'solve', 'ask action', 'fire']);
  assert.equal(s.options.triggerCallback, false);
  assert.deepEqual([s.pending.type, s.pending.token, s.pending.callbackName], ['turnstile', TOKEN, 'done']);
  assert.equal(s.cards[0].kind, 'commit');
  assert.match(s.cards[0].title, /CAPTCHA is solved/);
});

test('a no means the callback never runs, and the user is not asked a second way', async () => {
  const s = setup({ answers: ['deny'] });
  const r = await s.gate.takeover('CAPTCHA', { captcha: true });
  assert.match(r.reason, /said no/);
  assert.deepEqual(s.order, ['detect', 'solve', 'ask action']);
});

test('without a callback nothing is asked, because nothing is sent yet', async () => {
  const s = setup({ callback: false });
  assert.equal((await s.gate.takeover('CAPTCHA', { captcha: true })).ok, true);
  assert.deepEqual(s.order, ['detect', 'solve']);
});

test('every failure goes to the user, with the reason in the log', async () => {
  for (const reason of ['page-changed', 'no-sitekey', 'timeout', 'ERROR_ZERO_BALANCE']) {
    const s = setup({ result: { ok: false, reason } });
    assert.equal((await s.gate.takeover('CAPTCHA', { captcha: true })).ok, true);
    assert.deepEqual(s.order, ['detect', 'solve', 'ask takeover']);
    const [a, ...more] = attempts(s);
    assert.equal(more.length, 0);
    assert.deepEqual({ ...a, timestamp: 0 }, { timestamp: 0, type: 'turnstile', provider: 'capsolver', result: 'failed', reason });
    assert.equal(s.events().find(e => e.type === 'captcha-fallback').reason, reason);
  }
  const crash = setup({ result: new Error(`boom ${KEY}`) });
  await crash.gate.takeover('CAPTCHA', { captcha: true });
  assert.equal(attempts(crash)[0].reason, 'page-error');
  const none = setup({ detected: { type: null } });
  await none.gate.takeover('CAPTCHA', { captcha: true });
  assert.deepEqual(none.order, ['detect', 'ask takeover']);
});

test('paid attempts stop at the daily limit, across sessions, and start again the next day', async () => {
  const dir = tempDir(), config = { ...ON, captchaDailyLimit: 2 };
  let now = new Date(2026, 11, 28, 10);
  const go = async () => {
    const s = setup({ config });
    Object.assign(s.gate, { dir, now: () => now }); // a new session with the same folder
    await s.gate.takeover('CAPTCHA', { captcha: true });
    return s;
  };
  for (const expected of [true, true, false]) assert.equal((await go()).order.includes('solve'), expected);
  const last = await go();
  assert.deepEqual(last.order, ['detect', 'ask takeover']);
  assert.equal(last.events().find(e => e.type === 'captcha-fallback').reason, 'daily-limit');
  now = new Date(2026, 11, 29, 10);
  assert.ok((await go()).order.includes('solve'));
  for (const bad of [-1, 1.5, '5', null]) assert.throws(() => new Policy({ config: { captchaDailyLimit: bad } }), /captchaDailyLimit/);
});

test('without its optional packages automation mode says what to install, and the rest works', () => {
  const dir = tempDir(), root = path.join(__dirname, '..');
  for (const part of ['scripts', 'src', 'package.json']) fs.cpSync(path.join(root, part), path.join(dir, part), { recursive: true });
  const env = { ...process.env, AGENTIC_HUMAN_HOME: path.join(dir, 'data'), AGENTIC_HUMAN_CONFIG: '' };
  const run = (...args) => execFileSync(process.execPath, [path.join(dir, 'scripts/cli.cjs'), ...args], { env, encoding: 'utf8', stdio: 'pipe' });
  assert.match(run('doctor', '--verbose'), /packages are not installed[^\n]*playwright-extra/);
  assert.match(run('site', 'a.test'), /allowed/);
});

test('a token that got too old while the user decided is not used', async t => {
  const s = setup(), real = Date.now;
  t.after(() => { Date.now = real; });
  const ask = s.gate.askUser;
  s.gate.askUser = async card => { if (card.type === 'action') Date.now = () => real() + TOKEN_LIFE_MS + 5000; return ask(card); };
  await s.gate.takeover('CAPTCHA', { captcha: true });
  assert.deepEqual(s.order, ['detect', 'solve', 'ask action', 'ask takeover']);
  assert.equal(s.gate.grant, null);
});

test('the user is asked as before when the mode is off, not set up, not for a CAPTCHA, or rehearsing', async () => {
  for (const config of [{}, { ...ON, automationMode: false }, { ...ON, captchaProvider: 'none' }, { ...ON, captchaApiKey: '' }]) {
    const s = setup({ config });
    await s.gate.takeover('CAPTCHA', { captcha: true });
    assert.deepEqual(s.order, ['ask takeover']);
  }
  const login = setup();
  await login.gate.takeover('Log in and solve the CAPTCHA');
  assert.deepEqual(login.order, ['ask takeover']);
  const rehearsal = setup();
  rehearsal.gate.startRehearsal('x');
  await rehearsal.gate.takeover('CAPTCHA', { captcha: true });
  assert.deepEqual(rehearsal.order, ['ask takeover']);
});

test('neither the key nor a token reaches the log or the card', async () => {
  for (const s of [setup(), setup({ result: { ok: false, reason: `bad key ${KEY}` } }), setup({ result: { ok: false, reason: KEY } })]) {
    await s.gate.takeover('CAPTCHA', { captcha: true });
    const all = JSON.stringify([s.events(), s.cards]);
    assert.ok(!all.includes(KEY) && !all.includes(TOKEN));
  }
  assert.match(mask('grc', TOKEN), /^••• \(200 or more/); // hidden, but the card says that it is there
  assert.equal(mask('message', 'word '.repeat(100)), 'word '.repeat(100));
});

test('what the page sends while a CAPTCHA is being solved is held for the user', async () => {
  const context = { on() {}, off() {} };
  let fulfilled = null;
  const request = { method: () => 'POST', resourceType: () => 'document', isNavigationRequest: () => true, url: () => 'https://example.com/send', headers: () => ({}), postData: () => 'a=1', frame: () => ({ url: () => 'https://example.com/a' }) };
  const s = setup({ answers: ['deny', 'deny'], solver: { solveCaptcha: async () => {
    // The page submits as soon as the field is filled in.
    await s.layer.onRequest(context, { request: () => request, fallback: () => { fulfilled = 'sent'; }, fulfill: async r => { fulfilled = r.status; }, abort: async () => {} });
    return { ok: true, type: 'turnstile', token: TOKEN };
  } } });
  s.page.context = () => context;
  s.layer.contexts.set(context, { until: 0, holds: new Set(), responses: [], failed: 0 });
  // An earlier yes for the same site must not cover it.
  s.gate.grant = { approved: true, url: 'https://example.com/send', page: 'https://example.com/a', said: ['1'], kind: 'message' };
  await s.gate.takeover('CAPTCHA', { captcha: true });
  assert.equal(fulfilled, 204);
  assert.equal(s.cards[0].type, 'request');
});

test('a CAPTCHA that cannot be solved, or is on a read-only site, costs nothing', async () => {
  const v3 = setup({ detected: { type: 'recaptcha', siteKey: 'k', unsupported: 'recaptcha-v3' } });
  const read = setup({ config: { ...ON, sites: { 'example.com': { access: 'read' } } } });
  for (const [s, reason] of [[v3, 'unsupported-variant'], [read, 'read-only-site']]) {
    await s.gate.takeover('CAPTCHA', { captcha: true });
    assert.ok(!s.order.includes('solve') && s.order.includes('ask takeover'));
    assert.equal(s.events().find(e => e.type === 'captcha-fallback').reason, reason);
    assert.ok(!fs.existsSync(path.join(s.dir, 'captcha-attempts.json')));
  }
});

test('the solver does not see frames of other sites, or what follows the path of an address', async () => {
  const frame = (url, html) => {
    const { window } = new JSDOM(html, { url, runScripts: 'dangerously' });
    return { url: () => url, isDetached: () => false, evaluate: async (fn, arg) => window.eval(`(${fn})`)(arg) };
  };
  const widget = '<div class="g-recaptcha" data-sitekey="k"></div>';
  const main = frame('https://example.com/a?session=private#x', '<h1>Shop</h1>');
  const ad = frame('https://ads.test/x', widget), own = frame('https://example.com/form?id=private', widget);
  const look = async frames => {
    const s = setup({ solver: { detectCaptcha: defaultSolver.detectCaptcha } });
    Object.assign(s.page, { url: main.url, mainFrame: () => main, frames: () => frames });
    await s.gate.takeover('CAPTCHA', { captcha: true });
    return s;
  };
  assert.deepEqual((await look([main, ad])).order, ['ask takeover']);
  const s = await look([main, ad, own]);
  assert.ok(s.order.includes('solve'));
  const sent = await defaultSolver.detectCaptcha(s.options.page);
  assert.deepEqual([sent.pageUrl, sent.frameUrl], ['https://example.com/a', 'https://example.com/form']);
});

test('stopping while a CAPTCHA is being solved ends it there', async () => {
  const s = setup({ callback: false, solver: { solveCaptcha: async () => { s.gate.stop(); return { ok: true, type: 'turnstile', token: TOKEN }; } } });
  assert.match((await s.gate.takeover('CAPTCHA', { captcha: true })).reason, /stopped the agent/);
});

test('browser_close ends the browser before it is reported closed', async () => {
  const order = [], transport = { onmessage: m => order.push(`got ${m.id}`), send: async m => { order.push(`answer ${m.id}`); } };
  closeForReal(transport, async () => { order.push('closed'); });
  transport.onmessage({ id: 1, method: 'tools/call', params: { name: 'browser_snapshot' } });
  transport.onmessage({ id: 2, method: 'tools/call', params: { name: 'browser_close' } });
  await transport.send({ id: 1, result: {} });
  await transport.send({ id: 2, result: {} });
  assert.deepEqual(order, ['got 1', 'got 2', 'answer 1', 'closed', 'answer 2']);
});

/* ---------- the approval gate stays ---------- */

test('no risky kind is covered by anything given earlier', async () => {
  const sites = { 'example.com': { allow: ['payment', 'destructive', 'message', 'commit', 'Send', 'Confirm'] } };
  const reviewer = { command: [process.execPath, '-e', 'console.log(JSON.stringify({decision:"allow"}))'], mode: 'decide' };
  const labels = { payment: 'Pay now', destructive: 'Delete', message: 'Send', commit: 'Confirm' };
  for (const config of [{ sites }, { reviewer }]) for (const [kind, visible] of Object.entries(labels)) {
    const plain = makeGate({ config });
    assert.equal((await plain.gate.checkAction(facts({ visible }))).ok, true);
    assert.equal(plain.cards.length, 0);
    const strict = makeGate({ config: { ...config, automationMode: true } });
    assert.equal((await strict.gate.checkAction(facts({ visible }))).ok, false);
    assert.deepEqual([strict.cards[0].kind, strict.cards[0].once], [kind, true]);
  }
});

test('"always" is not stored, a task permission is not given, and an approved plan still asks', async () => {
  const dir = tempDir(), file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ automationMode: true }));
  const always = { decision: 'allow', remember: true };
  const { gate, cards } = makeGate({ dir, answers: [always, always], policy: new Policy({ env: { AGENTIC_HUMAN_CONFIG: file } }) });
  assert.equal((await gate.checkAction(facts({ visible: 'Send' }))).ok, true);
  gate.grant = null;
  assert.equal((await gate.checkRequest({ method: 'POST', url: 'https://example.com/x', page: 'https://example.com/a', fields: [], readable: true })).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { automationMode: true });
  assert.match((await gate.propose({ goal: 'x', hosts: ['example.com'], actions: { message: 2 } })).reason, /one by one/);
  assert.equal(cards.length, 2);

  const plan = makeGate({ config: { automationMode: true }, answers: ['allow', 'allow'] });
  plan.gate.startRehearsal('x');
  await plan.gate.checkAction(facts({ visible: 'Send' }));
  await plan.gate.reviewPlan();
  assert.equal((await plan.gate.checkAction(facts({ visible: 'Send' }))).ok, true);
  assert.deepEqual(plan.cards.map(c => c.type), ['plan', 'action']);
  assert.equal(plan.gate.mode, 'live');
});

test('a takeover without a window says how to get one', async () => {
  const s = setup({ result: { ok: false, reason: 'timeout' } });
  s.gate.windowless = true;
  await s.gate.takeover('CAPTCHA', { captcha: true });
  assert.match(s.cards[0].why, /config set headless false/);
});

/* ---------- with the real module, on a page without a browser ---------- */

test('the real module fills in the field first and runs the callback only after a yes', async () => {
  for (const [answer, calls] of [['deny', 0], ['allow', 1]]) {
    const dom = new JSDOM(`<form action="https://example.com/join" method="post"><input name="email" value="a@x.test">
      <div class="g-recaptcha" data-sitekey="k1" data-callback="done"><textarea name="g-recaptcha-response"></textarea></div></form>
      <script>window.calls = []; function done(t) { calls.push(t); }</script>`, { url: 'https://example.com/a', runScripts: 'dangerously' });
    const { window } = dom, field = () => window.document.querySelector('textarea').value;
    const inside = (fn, ...args) => window.eval(`(${fn})`)(...args);
    const frame = { url: () => 'https://example.com/a', isDetached: () => false, evaluate: async (fn, arg) => inside(fn, arg),
      locator: selector => ({ first: () => ({ evaluate: async (fn, arg) => inside(fn, window.document.querySelector(selector), arg) }) }) };
    const s = setup({ answers: [answer] });
    Object.assign(s.page, { mainFrame: () => frame, frames: () => [frame] });
    let atCard = null;
    const ask = s.gate.askUser;
    s.gate.askUser = async card => { atCard = [field(), window.calls.length]; return ask(card); };
    s.layer.solver = { ...defaultSolver, solveCaptcha: async ({ page, triggerCallback }) => {
      await injectToken(frame, await defaultSolver.detectCaptcha(page), TOKEN, triggerCallback);
      return { ok: true, type: 'recaptcha', token: TOKEN };
    } };
    const r = await s.gate.takeover('CAPTCHA', { captcha: true });
    await new Promise(ok => window.setTimeout(ok, 20));
    assert.deepEqual(atCard, [TOKEN, 0]);
    assert.equal(window.calls.length, calls);
    assert.equal(r.ok, answer === 'allow');
    assert.equal(s.cards[0].destination, 'https://example.com/join');
    assert.ok(!JSON.stringify([s.events(), s.cards]).includes(TOKEN));
  }
});
