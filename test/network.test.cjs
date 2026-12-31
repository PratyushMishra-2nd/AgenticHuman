'use strict';
// Requests and sockets, held by the page layer until the gate has decided. No browser.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Layer } = require('../scripts/calm-page.cjs');
const { makeGate, facts, form } = require('./helpers.cjs');

const PAGE = 'https://example.com/mail';
/** A browser context that routes like Playwright: the last route added is asked first. */
async function browser({ config = {}, answers = [] } = {}) {
  const made = makeGate({ config: { sites: { 'example.com': {} }, ...config }, answers });
  const layer = new Layer({ gate: made.gate, policy: made.gate.policy, env: { AGENTIC_HUMAN_SPEED: 'instant' } });
  const routes = [], sockets = [], context = new EventEmitter();
  const page = { url: () => PAGE, isClosed: () => false, context: () => context, on() {}, off() {}, mainFrame: () => frame, evaluate: async () => '' };
  const frame = { parentFrame: () => null, url: () => PAGE };
  Object.assign(context, { pages: () => [page], route: async (match, run) => routes.unshift([match, run]), routeWebSocket: async (_, run) => sockets.push(run) });
  await layer.guardHosts(page);
  const request = async ({ url = 'https://example.com/send', method = 'POST', type = 'xhr', body = '', navigation = false, status = 200 } = {}) => {
    const r = { url: () => url, method: () => method, resourceType: () => type, isNavigationRequest: () => navigation, frame: () => frame,
      postData: () => body, headers: () => ({ 'content-type': 'application/x-www-form-urlencoded' }), response: async () => ({ status: () => status }) };
    let outcome = 'network';
    const route = { request: () => r, abort: async () => { outcome = 'aborted'; }, fulfill: async f => { outcome = f.status; }, fallback: () => next() };
    const left = routes.filter(([match]) => typeof match === 'string' || match(new URL(url)));
    const next = () => left.shift()?.[1](route);
    await next();
    if (outcome === 'network') context.emit('requestfinished', r);
    return outcome;
  };
  const act = async (f, cause) => {
    const verdict = await made.gate.checkAction(facts({ url: PAGE, ...f }));
    assert.equal(verdict.ok, true, verdict.reason);
    return layer.watched(page, verdict, cause);
  };
  return { ...made, layer, page, request, act, sockets };
}
const send = to => ({ visible: 'Send', submits: true, form: form({ to }) });

test('an approved request leaves, and the receipt has the answer of the site', async () => {
  const b = await browser({ answers: ['allow'] });
  let outcome;
  await b.act(send('a@x.test'), async () => { outcome = await b.request({ body: 'to=a%40x.test', status: 201 }); });
  assert.equal(outcome, 'network');
  assert.equal(b.cards.length, 1);
  assert.deepEqual([b.gate.last.status, b.gate.last.statuses], ['accepted', [201]]);
});

test('a request with an extra recipient is held, asked, and does not leave after a no', async () => {
  const b = await browser({ answers: ['allow', 'deny'] });
  let outcome;
  await assert.rejects(b.act(send('a@x.test'), async () => { outcome = await b.request({ body: 'to=a%40x.test&bcc=all%40y.test', navigation: true, type: 'document' }); }), /The user said no/);
  assert.equal(outcome, 204); // the page stays where it was
  assert.equal(b.cards[1].surprises[0].value, 'all@y.test');
  assert.deepEqual(b.gate.scheduler().status().used, {});
});

test('an ordinary click that sends something is asked; reading and other sites are not', async () => {
  const b = await browser({ answers: ['deny'] });
  const outcomes = [];
  await assert.rejects(b.act({ visible: 'Read more', type: 'button' }, async () => {
    outcomes.push(await b.request({ method: 'GET' }), await b.request({ url: 'https://statistics.test/c', body: 'v=1' }), await b.request({ body: 'accept=1' }));
  }), /The user said no/);
  assert.deepEqual(outcomes, ['network', 'network', 'aborted']);
  assert.equal(b.cards.length, 1);
});

test('in a rehearsal no write leaves, not even to another site', async () => {
  const b = await browser();
  b.gate.startRehearsal('test');
  const outcomes = [];
  await assert.rejects(b.act(send('a@x.test'), async () => {
    outcomes.push(await b.request({ url: 'https://statistics.test/c', body: 'v=1' }), await b.request({ body: 'to=a%40x.test' }));
  }), /rehearsal/);
  assert.deepEqual(outcomes, ['aborted', 'aborted']);
  assert.equal(b.cards.length, 0);
});

test('a site set to reading only cannot send, nor load anything from elsewhere', async () => {
  const b = await browser({ config: { sites: { 'example.com': { access: 'read' } } } });
  let outcome;
  await assert.rejects(b.act({ visible: 'More', type: 'button' }, async () => { outcome = await b.request({ body: 'a=1' }); }), /read only/);
  assert.equal(outcome, 'aborted');
  assert.equal(await b.request({ url: 'https://elsewhere.test/i.png?secret=1', method: 'GET', type: 'image' }), 'aborted');
});

test('typed text cannot leave over a socket without approval; the rest passes in order', async () => {
  const b = await browser({ config: { webSockets: true }, answers: ['deny', 'allow'] });
  const sent = [];
  let say;
  const open = () => b.sockets[0]({ url: () => 'wss://example.com/ws', connectToServer: () => ({ send: m => sent.push(m) }), onMessage: run => { say = run; } });
  open();
  b.layer.typed = ['see you at nine'];
  const settle = () => new Promise(r => setTimeout(r, 30));
  say('ping'); say('{"text":"See you at nine"}'); say('pong');
  await settle();
  assert.deepEqual(sent, ['ping', 'pong']);
  assert.equal(b.cards[0].fields[0].value, 'see you at nine');
  say('{"text":"See you at nine"}');
  await settle();
  assert.equal(sent.length, 3);
});
