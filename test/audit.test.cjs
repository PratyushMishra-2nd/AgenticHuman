'use strict';
// Runs the audit against a fake window in a vm. No browser is opened.
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { auditSource, selfTestSource } = require('../scripts/audit.cjs');

// A clean, ordinary-looking page. Bound functions print as native code, like real getters.
const WINDOW = `
  globalThis.window = globalThis;
  globalThis.location = { href: 'https://example.com/' };
  class Navigator {}
  const values = { webdriver: false, userAgent: 'Chrome/140', languages: ['en'], plugins: [], platform: 'Win32', hardwareConcurrency: 8 };
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(Navigator.prototype, name, { get: (() => value).bind(null), configurable: true });
  globalThis.Navigator = Navigator;
  globalThis.navigator = new Navigator();
  globalThis.document = { scripts: [], getElementById: () => null, querySelectorAll: () => [] };
`;
function page(setup = '') {
  const context = vm.createContext({});
  vm.runInContext(WINDOW + setup, context);
  return context;
}
const run = (context, source) => JSON.parse(vm.runInContext(`JSON.stringify((${source})())`, context));
const names = report => report.findings.map(f => f.name);

test('a plain page is clean', () => {
  assert.deepEqual(run(page(), auditSource()).findings, []);
});

test('planted webdriver flag and fake globals are caught', () => {
  const report = run(page(`
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => true, configurable: true });
    window.__playwright__binding__ = 1;
    document.cdc_fake = 1;
  `), auditSource());
  for (const name of ['navigator.webdriver', 'Navigator.prototype.webdriver', 'window.__playwright__binding__', 'document.cdc_fake'])
    assert.ok(names(report).includes(name), name);
  assert.equal(report.webdriver, true);
  assert.equal(report.clean, false);
});

test('the plugin reports its own cursor, F9 hook, headless agent and patched functions', () => {
  const report = run(page(`
    window.__agenticHumanKey = true;
    window.__agenticHumanPause = () => {};
    document.getElementById = id => (id === '__agentic_human_cursor' ? {} : null);
    document.scripts = [{ src: 'chrome-extension://abc/x.js', textContent: '' }];
    Object.defineProperty(Navigator.prototype, 'userAgent', { get: (() => 'HeadlessChrome/140').bind(null) });
    navigator.platform2 = 1;
    Object.getOwnPropertyDescriptor = ((real) => function (a, b) { return real(a, b); })(Object.getOwnPropertyDescriptor);
  `), auditSource());
  for (const name of ['window.__agenticHumanKey', 'window.__agenticHumanPause', '#__agentic_human_cursor',
    'navigator.userAgent', 'navigator.platform2', 'Object.getOwnPropertyDescriptor', 'script[0]'])
    assert.ok(names(report).includes(name), name);
});

test('the built-in self-test passes and removes what it planted', () => {
  const context = page();
  assert.deepEqual(run(context, selfTestSource()).missed, []);
  assert.deepEqual(run(context, auditSource()).findings, []);
});

test('same-origin frames are scanned recursively, cross-origin ones reported as uninspectable', () => {
  const inner = page('window.__selenium_inner = 1;');
  const middle = page();
  middle.document.querySelectorAll = () => [{ src: '/inner', contentWindow: vm.runInContext('globalThis', inner) }];
  const top = page();
  top.frames_ = [
    { src: '/middle', contentWindow: vm.runInContext('globalThis', middle) },
    { src: 'https://other.test/ad', get contentWindow() { throw new Error('SecurityError'); } },
    { src: 'https://other.test/two', contentWindow: {} },
  ];
  vm.runInContext('document.querySelectorAll = () => frames_', top);
  const report = run(top, auditSource());
  const found = report.findings.find(f => f.name === 'window.__selenium_inner');
  assert.equal(found.frame, 'top > frame[0] > frame[0]');
  assert.equal(report.framesScanned, 2);
  assert.deepEqual(report.findings.filter(f => f.category === 'uninspectable-frame').map(f => f.name),
    ['top > frame[1]', 'top > frame[2]']);
  assert.equal(report.clean, false);
});

test('findings are grouped by severity', () => {
  const report = run(page(`
    window.__playwright__binding__ = 1;
    window.__agenticHumanKey = true;
    document.querySelectorAll = () => [{ src: 'https://other.test', contentWindow: {} }];
  `), auditSource());
  assert.equal(report.bySeverity.high.length, 1);
  assert.equal(report.bySeverity.medium.length, 1);
  assert.equal(report.bySeverity.info.length, 1);
  assert.ok(report.findings.every(f => ['high', 'medium', 'info'].includes(f.severity)));
});

test('the gate keeps the file name used for --json', async () => {
  const { gate } = require('./helpers.cjs').makeGate({ answers: ['allow'] });
  const { input } = await gate.checkTool('browser_evaluate', { function: 'agentic-human:audit', filename: 'a.json' });
  assert.equal(input.filename, 'a.json');
});
