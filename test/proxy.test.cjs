'use strict';
// The whole chain without a browser: client <-> proxy <-> stand-in for Playwright MCP.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path'), fs = require('node:fs'), http = require('node:http');
const { PassThrough } = require('node:stream');
const readline = require('node:readline');
const { Proxy } = require('../scripts/proxy.cjs');
const { connect } = require('../scripts/link.cjs');
const { tempDir, facts, form } = require('./helpers.cjs');

// Answers like Playwright MCP. A click asks the gate over the link, as the page layer does.
const SERVER = `
const { connect } = require(${JSON.stringify(path.join(__dirname, '../scripts/link.cjs'))});
const facts = ${JSON.stringify(facts({ visible: 'Send', submits: true, form: form({ to: 'a@x.test' }) }))};
const peer = connect(process.env.AGENTIC_HUMAN_GATE, { userControl: () => {}, ink: () => {} });
require('readline').createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line), reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
  if (m.method === 'initialize') reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } });
  else if (m.method === 'tools/list') reply({ tools: ['browser_click', 'browser_snapshot', 'webmcp_buy', 'browser_run_code_unsafe'].map(name => ({ name })) });
  else if (m.method === 'tools/call') {
    const p = await peer;
    if (m.params.name !== 'browser_click') return reply({ content: [{ type: 'text', text: 'ok' }] });
    const v = await p.call('checkAction', [facts]);
    if (v.ok) await p.call('finish', [{ statuses: [200] }]);
    reply(v.ok ? { content: [{ type: 'text', text: 'clicked' }] } : { isError: true, content: [{ type: 'text', text: v.reason }] });
  }
});`;

async function client({ elicitation, answer, config = {}, open = () => {} } = {}) {
  const dir = tempDir(), input = new PassThrough(), output = new PassThrough(), waiting = new Map(), asked = [];
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'server.cjs'), SERVER);
  const env = { ...process.env, AGENTIC_HUMAN_CONFIG: file, AGENTIC_HUMAN_ARGS: '' };
  const proxy = new Proxy({ dir, env, input, output, open, command: [process.execPath, [path.join(dir, 'server.cjs')]] });
  await proxy.start();
  readline.createInterface({ input: output }).on('line', line => {
    const m = JSON.parse(line);
    if (m.method === 'elicitation/create') { asked.push(m.params.message); input.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer })}\n`); } else waiting.get(m.id)?.(m.result);
  });
  let id = 0;
  const request = (method, params) => new Promise(r => { waiting.set(++id, r); input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = (name, args = {}) => request('tools/call', { name, arguments: args });
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: elicitation ? { elicitation: {} } : {}, clientInfo: { name: 't', version: '1' } });
  return { proxy, request, call, asked, close: () => new Promise(r => { proxy.onClose = r; input.end(); }) };
}
const said = r => r.content.map(c => c.text).join('\n');

test('only known tools are offered, with the human ones added', async () => {
  const c = await client();
  const names = (await c.request('tools/list', {})).tools.map(t => t.name);
  assert.ok(names.includes('browser_click') && names.includes('human_takeover'));
  assert.ok(!names.includes('webmcp_buy') && !names.includes('browser_run_code_unsafe'));
  assert.match(said(await c.call('webmcp_buy')), /not on the list/);
  await c.close();
});

test('a client that can ask the user shows the card, and the agent gets a receipt', async () => {
  const c = await client({ elicitation: true, answer: { action: 'accept', content: { approve: true } } });
  const r = await c.call('browser_click', { element: 'Submit form', target: 'e1' });
  assert.match(c.asked[0], /Click "Send"[\s\S]*The agent said: "Submit form"[\s\S]*to: a@x\.test/);
  assert.match(said(r), /clicked[\s\S]*Receipt: "Send" on example\.com: accepted/);
  await c.close();
});

test('declining, or accepting without the tick, is a no', async () => {
  for (const answer of [{ action: 'decline' }, { action: 'accept', content: { approve: false, note: 'wrong person' } }]) {
    const c = await client({ elicitation: true, answer });
    const r = await c.call('browser_click', { element: 'Send', target: 'e1' });
    assert.equal(r.isError, true);
    if (answer.content) assert.match(said(r), /wrong person/);
    await c.close();
  }
});

/** Presses a button on the approval page the way its script does. */
const press = (url, route, body = {}, headers = {}) => new Promise((ok, bad) => {
  const u = new URL(url);
  const req = http.request({ host: u.hostname, port: u.port, path: route, method: 'POST', headers: { 'x-token': u.hash.slice(1), 'content-type': 'application/json', ...headers } }, res => {
    let t = ''; res.on('data', d => (t += d)).on('end', () => ok({ code: res.statusCode, body: JSON.parse(t || '{}') }));
  });
  req.on('error', bad).end(JSON.stringify(body));
});

test('a client that cannot ask gets the approval page, which needs its secret and its own address', async () => {
  const seen = [];
  const c = await client({ open: async url => {
    seen.push((await press(url, '/state', {}, { 'x-token': 'wrong' })).code, (await press(url, '/state', {}, { host: 'evil.test' })).code);
    const { card } = (await press(url, '/state')).body;
    seen.push(card.title, (await press(url, '/answer', { id: 'other', decision: 'allow' })).code);
    await press(url, '/answer', { id: card.id, decision: 'allow' });
  } });
  assert.match(said(await c.call('browser_click', { element: 'Send', target: 'e1' })), /clicked/);
  assert.deepEqual(seen, [403, 403, 'Click "Send"', 409]);
  await c.close();
});

test('a client with nobody at it falls back to the page', async () => {
  let opened = 0;
  const c = await client({ elicitation: true, answer: { action: 'cancel' }, open: async url => {
    opened++;
    const { card } = (await press(url, '/state')).body;
    await press(url, '/answer', { id: card.id, decision: 'deny' });
  } });
  assert.equal((await c.call('browser_click', { element: 'Send', target: 'e1' })).isError, true);
  assert.equal(opened, 1);
  await c.close();
});

test('calls sent together run one after the other', async () => {
  let open = 0, most = 0;
  const c = await client();
  const real = c.proxy.forward.bind(c.proxy);
  c.proxy.forward = async (...a) => { most = Math.max(most, ++open); const r = await real(...a); open--; return r; };
  await Promise.all([1, 2, 3].map(() => c.call('browser_snapshot')));
  assert.equal(most, 1);
  await c.close();
});

test('the link refuses a wrong secret', async () => {
  const c = await client();
  const [host, port] = c.proxy.link.address.split(':');
  const peer = await connect(`${host}:${port}:wrong`, {});
  await assert.rejects(peer.call('ready'), /not running/);
  await c.close();
});
