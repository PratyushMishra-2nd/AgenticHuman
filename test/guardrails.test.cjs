'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const { loadSettings, isAllowedUrl } = require('../scripts/settings.cjs');
const { bezierPath, pickPoint, neighbourKey } = require('../scripts/human-input.cjs');
const { typingPlan, SPEEDS, Layer } = require('../scripts/calm-page.cjs');
const { makeGate } = require('./helpers.cjs');
const guardHosts = page => { const { gate } = makeGate(); return new Layer({ gate, policy: gate.policy, env: {} }).guardHosts(page); };

test('only example.com and localhost are allowed by default', () => {
  for (const url of ['https://example.com/a', 'example.com', 'localhost:3000/x', 'http://127.0.0.1:8080', 'about:blank'])
    assert.equal(isAllowedUrl(url), true, url);
  for (const url of ['https://mail.google.com', 'https://example.com.evil.test', 'https://evil.test/?u=example.com',
    'https://example.com@evil.test', 'file:///etc/passwd', 'javascript:alert(1)'])
    assert.equal(isAllowedUrl(url), false, url);
});

test('--allow-host adds exact hosts or subdomains', async () => {
  const { hosts, ignoreHours } = loadSettings({ AGENTIC_HUMAN_ARGS: '--allow-host staging.test --allow-host=*.qa.test --ignore-hours' });
  assert.equal(ignoreHours, true);
  assert.equal(isAllowedUrl('https://staging.test', hosts), true);
  assert.equal(isAllowedUrl('https://a.qa.test', hosts), true);
  assert.equal(isAllowedUrl('https://a.staging.test', hosts), false);
  const { gate } = makeGate();
  assert.equal((await gate.checkTool('browser_navigate', { url: 'https://staging.test' })).ok, false);
  assert.equal((await gate.checkTool('browser_tabs', { action: 'new', url: 'https://other.test' })).ok, false);
  assert.throws(() => loadSettings({ AGENTIC_HUMAN_ARGS: '--allow-host' }), /host/);
});

test('the audit marker is swapped for the real script', async () => {
  const { gate, cards } = makeGate({ answers: ['allow'] });
  const { input } = await gate.checkTool('browser_evaluate', { function: 'agentic-human:audit' });
  assert.match(input.function, /function auditPage/);
  assert.match(cards[0].title, /only reports/);
});

test('the browser aborts navigation to other hosts and leaves redirected ones', async () => {
  let matches, handle, onNavigate, address = 'about:blank';
  const frame = { url: () => address };
  const page = {
    context: () => ({ route: async (m, h) => { if (typeof m === 'function') { matches = m; handle = h; } } }),
    on: (event, f) => { if (event === 'framenavigated') onNavigate = f; },
    off: () => {},
    mainFrame: () => frame,
    url: () => address,
    goto: async url => { address = url; },
  };
  await guardHosts(page);
  assert.equal(matches(new URL('https://evil.test/')), true);
  assert.equal(matches(new URL('https://example.com/')), false);
  const act = (navigation, parent) => {
    let did;
    handle({
      request: () => ({ isNavigationRequest: () => navigation, url: () => 'https://evil.test/', frame: () => ({ url: () => 'https://example.com/', parentFrame: () => parent }) }),
      abort: () => { did = 'abort'; },
      fallback: () => { did = 'pass'; },
    });
    return did;
  };
  assert.equal(act(true, null), 'abort');
  assert.equal(act(true, {}), 'pass'); // embedded frame
  assert.equal(act(false, null), 'pass'); // image, script
  address = 'https://evil.test/landed';
  await onNavigate(frame);
  assert.equal(address, 'about:blank');
});

test('the mouse follows a curve that ends on target and stays on screen', () => {
  let n = 0;
  const random = () => [0.95, 0.9, 0.3, 0.7][n++ % 4];
  const route = bezierPath({ x: 0, y: 0 }, { x: 400, y: 0 }, 20, { random, viewport: { width: 500, height: 300 } });
  assert.deepEqual(route.at(-1), { x: 400, y: 0 });
  assert.ok(route.some(p => p.y > 5), 'not a straight line');
  assert.ok(route.every(p => p.x >= 0 && p.y >= 0));
  for (let i = 0; i < 500; i++) {
    const p = pickPoint({ width: 100, height: 20 });
    assert.ok(p.x >= 15 && p.x <= 85 && p.y >= 3 && p.y <= 17);
  }
});

test('typos are neighbouring keys inside words, and the text itself is unchanged', () => {
  assert.equal(neighbourKey('q'), 'w');
  assert.equal(neighbourKey(' '), null);
  const plan = typingPlan('Hi there', SPEEDS.calm, { typos: true, random: () => 0 });
  assert.equal(plan.map(s => s.text).join(''), 'Hi there');
  assert.equal(plan[0].typo, undefined);
  assert.ok(plan.some(s => s.typo));
  assert.ok(typingPlan('Hi there', SPEEDS.calm).every(s => !s.typo));
});

test('no launch flag hides automation', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/mcp-config.json'), 'utf8'));
  assert.deepEqual(config.browser.launchOptions.args, ['--disable-blink-features=']);
  const proxy = fs.readFileSync(path.join(__dirname, '../scripts/proxy.cjs'), 'utf8');
  assert.match(proxy, /mcp-config\.json/);
  assert.doesNotMatch(proxy, /AutomationControlled|user-agent/);
});

// A stand-in page whose goto() raises a dialog, as a "Leave site?" handler would.
function fakeSite(dialogType) {
  const listeners = {}, log = { routes: 0, handle: null, accepted: 0, address: 'about:blank' };
  const context = { route: async (m, handle) => { if (typeof m === 'function') { log.routes++; log.handle = handle; } } };
  const frame = { url: () => log.address };
  const page = {
    context: () => context,
    on: (event, f) => (listeners[event] ||= new Set()).add(f),
    off: (event, f) => listeners[event]?.delete(f),
    mainFrame: () => frame,
    url: () => log.address,
    goto: async url => {
      for (const f of listeners.dialog || []) await f({ type: () => dialogType, accept: async () => { log.accepted++; } });
      log.address = url;
    },
  };
  const land = async url => {
    log.address = url;
    for (const f of listeners.framenavigated || []) await f(frame);
  };
  return { page, log, listeners, land };
}
function send(handle, frame) {
  let did;
  handle({
    request: () => ({ isNavigationRequest: () => true, frame }),
    abort: () => { did = 'abort'; },
    fallback: () => { did = 'pass'; },
  });
  return did;
}

test('a form posted to an unlisted host is aborted', async () => {
  const site = fakeSite();
  await guardHosts(site.page);
  assert.equal(send(site.log.handle, () => ({ parentFrame: () => null })), 'abort');
});

test('a popup to an unlisted host is aborted before it has a frame, and each page is watched', async () => {
  const site = fakeSite();
  const { gate } = makeGate(), layer = new Layer({ gate, policy: gate.policy, env: {} });
  await layer.guardHosts(site.page);
  const popup = { ...fakeSite().page, context: site.page.context };
  await layer.guardHosts(popup);
  assert.equal(site.log.routes, 1);
  assert.equal(send(site.log.handle, () => { throw new Error('frame not ready'); }), 'abort');
});

test('an unlisted page cannot hold the tab with a beforeunload box', async () => {
  const site = fakeSite('beforeunload');
  await guardHosts(site.page);
  await site.land('https://evil.test/sticky');
  assert.equal(site.log.address, 'about:blank');
  assert.equal(site.log.accepted, 1);
  assert.equal(site.listeners.dialog.size, 0, 'listener removed afterwards');
});

test('other dialogs are left for the user', async () => {
  const site = fakeSite('confirm');
  await guardHosts(site.page);
  await site.land('https://evil.test/');
  assert.equal(site.log.accepted, 0);
});
