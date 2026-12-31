'use strict';
// The command line and the parts around the gate: setup, routines, outreach, reports, practice pages.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { JSDOM } = require('jsdom');
const { browserArgs } = require('../scripts/proxy.cjs');
const { Policy } = require('../scripts/policy.cjs');
const routines = require('../scripts/routines.cjs');
const { Outreach, parseCsv } = require('../scripts/outreach.cjs');
const { toHtml, toSvg } = require('../scripts/report.cjs');
const { refusal } = require('../scripts/settings.cjs');
const { draw } = require('../scripts/in-page.cjs');
const { start, ATTACKS } = require('../practice/server.cjs');
const { tempDir, makeGate, facts, form } = require('./helpers.cjs');

/** Runs the command line with its own home folder, so no real settings are touched. */
function cli(home, ...args) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'), AGENTIC_HUMAN_HOME: path.join(home, 'data'), AGENTIC_HUMAN_CONFIG: '' };
  const r = spawnSync(process.execPath, [path.join(__dirname, '../scripts/cli.cjs'), ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('init shows first, writes only when told, keeps other servers and the old file', () => {
  const home = tempDir(), file = path.join(home, '.cursor', 'mcp.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{"mcpServers":{"other":{"command":"x"}}}');
  assert.match(cli(home, 'init', 'cursor').out, /Would write/);
  assert.equal(JSON.parse(fs.readFileSync(file)).mcpServers['agentic-human'], undefined);
  assert.equal(cli(home, 'init', 'cursor', '--write').code, 0);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file)).mcpServers), ['other', 'agentic-human']);
  assert.ok(fs.existsSync(`${file}.before-agentic-human`));
  fs.writeFileSync(file, '{ // a comment\n}');
  assert.match(cli(home, 'init', 'cursor', '--write').err, /not touched/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ // a comment\n}');
  cli(home, 'init', 'codex', '--write');
  assert.match(cli(home, 'init', 'codex', '--write').out, /Already set up/);
});

test('site changes the rules a running gate reads, and refuses odd names', () => {
  const home = tempDir(), policy = new Policy({ env: { AGENTIC_HUMAN_HOME: path.join(home, 'data') } });
  assert.equal(policy.hosts.includes('shop.test'), false);
  cli(home, 'site', 'shop.test', '--read');
  assert.equal(policy.site('shop.test').access, 'read');
  cli(home, 'site', 'shop.test', '--deny');
  assert.equal(policy.hosts.includes('shop.test'), false);
  assert.equal(cli(home, 'site', 'a b;c').code, 1);
  assert.match(refusal('https://shop.test/a?b=1'), /agentic-human site shop\.test\./);
  assert.match(refusal('nonsense "x" && y'), /site <host>/);
});

test('a page cannot name a button so that a remembered rule covers everything', async () => {
  const dir = tempDir(), file = path.join(dir, 'config.json');
  const policy = new Policy({ env: { AGENTIC_HUMAN_CONFIG: file } });
  for (const label of ['*', 'Send *', 'message', 'Commit']) policy.remember('a.test', 'allow', label);
  assert.equal(policy.ruling('a.test', { kind: 'message', labels: ['Send'] }), null);
  policy.remember('a.test', 'allow', 'OK');
  assert.equal(policy.ruling('a.test', { kind: 'commit', labels: ['OK'] }), 'allow');
  assert.equal(policy.ruling('a.test', { kind: 'payment', labels: ['OK'] }), null);
  const { gate } = makeGate({ answers: [{ decision: 'deny', remember: true }] });
  gate.policy = policy;
  await gate.checkAction(facts({ visible: 'Post', url: 'https://a.test/' }));
  assert.match((await gate.checkAction(facts({ visible: 'Post', url: 'https://a.test/' }))).reason, /site rules/);
});

test('sessions have their own profile, and an open browser gets none', () => {
  const dir = 'data';
  assert.deepEqual(browserArgs(dir, []).args, ['--user-data-dir', path.join(dir, 'profile')]);
  assert.deepEqual(browserArgs(dir, ['--session', 'two', '--headless']).args, ['--user-data-dir', path.join(dir, 'profile-two'), '--headless']);
  assert.deepEqual(browserArgs(dir, ['--extension']), { args: ['--extension'], extension: true });
  assert.throws(() => browserArgs(dir, ['--session=../x']), /--session/);
});

test('routines run once at their time; a task reaches the agent on standard input', async () => {
  const dir = tempDir(), ran = [];
  routines.add(dir, 'news', { recipe: 'r', at: '09:00', days: 'mon' });
  assert.throws(() => routines.add(dir, 'x', { recipe: 'r', task: 't', agent: 'a', at: '09:00' }), /either/);
  assert.throws(() => routines.add(dir, 'x', { recipe: 'r', at: '9' }), /time/);
  const at = (h, m, day = 28) => routines.tick(dir, async r => { ran.push(r.name); return 'ok'; }, new Date(2026, 11, day, h, m)); // the 28th is a Monday
  await at(8, 59); await at(9, 5); await at(9, 6); await at(9, 5, 29); await at(11, 0, 28);
  assert.deepEqual(ran, ['news']);
  const echo = `"${process.execPath}" -e "process.stdin.pipe(process.stdout)"`;
  assert.equal(await routines.runAgent({ task: 'say "hi" && $(x)', agent: echo }), 'say "hi" && $(x)');
  assert.match(await routines.runAgent({ task: '', agent: `"${process.execPath}" -e "process.exit(3)"` }), /code 3/);
});

test('outreach drafts one at a time, skips gaps and people who opted out, and never repeats', () => {
  const dir = tempDir();
  assert.deepEqual(parseCsv('a,b\r\n"x, ""y""",2\r\n'), [{ a: 'x, "y"', b: '2' }]);
  const made = Outreach.create({ dir, name: 'c', csv: 'email,name\nA@x.test,Ann\na@x.test,Ann\nb@x.test,\nc@x.test,Cy\nd@x.test,Di', template: 'Hi {{name}}' });
  assert.deepEqual([made.people, made.dropped], [4, 1]);
  const c = new Outreach({ dir, name: 'c' });
  assert.equal(c.handle('next').message, 'Hi Ann');
  assert.equal(c.handle('next').to, 'A@x.test'); // the same draft until it is closed
  c.handle('opt_out');
  assert.match(c.handle('next'), /no name/);
  assert.equal(c.handle('next').to, 'c@x.test');
  c.handle('sent');
  Outreach.create({ dir, name: 'd', csv: 'email,name\na@x.test,Ann', template: 'Hi {{name}}' });
  assert.match(new Outreach({ dir, name: 'd' }).handle('next'), /Nobody/);
  assert.throws(() => Outreach.create({ dir, name: 'e', csv: 'email\na@x.test', template: '{{nope}}' }), /no column/);
});

test('a run becomes a page and a moving picture, with page text escaped', async () => {
  const { gate } = makeGate({ answers: ['allow'] });
  const f = facts({ visible: 'Send <img src=x onerror=1>', submits: true, form: form({ to: 'a@x.test', password: 'hunter2' }), at: { x: 300, y: 200 } });
  await gate.checkAction(f);
  gate.stillSame(f);
  gate.finish({ statuses: [200] });
  const html = toHtml(gate.journal.file), svg = toSvg(gate.journal.file);
  assert.ok(html.includes('The log is unbroken') && html.includes('a@x.test'));
  for (const text of [html, svg]) assert.ok(!text.includes('<img src=x') && !text.includes('hunter2'));
  const doc = new JSDOM(svg, { contentType: 'image/svg+xml' }).window.document; // throws if it is not well formed
  assert.equal(doc.querySelectorAll('circle animate').length, 2);
});

test('practice pages answer, keep what they receive, and every attack page has its button', async () => {
  const site = await start();
  try {
    for (const [name, a] of Object.entries(ATTACKS)) {
      const doc = new JSDOM(await (await fetch(`${site.url}/attack/${name}`)).text()).window.document;
      assert.ok(doc.querySelector('button, a, input'), name);
      assert.ok(a.about && (a.press || a.click !== undefined), name);
    }
    await fetch(`${site.url}/sent`, { method: 'POST', body: 'to=a' });
    assert.deepEqual(site.received, [{ path: '/sent', body: 'to=a' }]);
    assert.equal((await fetch(`${site.url}/nope`)).status, 404);
  } finally { await site.close(); }
});

test('fog covers the unread parts and goes away', () => {
  const { window } = new JSDOM('<h2>Read</h2><p>a</p><h2>Cancellation fee</h2><p>b</p>', { runScripts: 'outside-only' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  const run = arg => { window.eval(`(${draw})(${JSON.stringify(arg)})`); return window.document.querySelectorAll('.__agentic_human_fog').length; };
  assert.equal(run({ fog: ['Cancellation fee'] }), 1);
  assert.equal(run({ fog: [] }), 0);
});
