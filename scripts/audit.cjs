'use strict';
// Reports what a page can see of the automation. It reports, it does not hide.
// Ported from antibot-qa/audit.py.
//
// auditPage and selfTest are sent to the browser as source text, so each must
// not use anything from outside its own body.

function auditPage(scope) {
  const top = scope || globalThis;
  const SEVERITY = {
    webdriver: 'high', headless: 'high', 'leaked-global': 'high', // one check tells a site
    'plugin-footprint': 'medium', descriptor: 'medium', 'non-native-function': 'medium', 'injected-script': 'medium',
    'uninspectable-frame': 'info',
  };
  const MAX_DEPTH = 5;
  const marker = /(__playwright|__pw[A-Z_]|__puppeteer|__selenium|__webdriver|__driver_|__nightmare|_phantom|callPhantom|domAutomation|\$?cdc_)/;
  const ours = /^__agentic/;
  const findings = [];
  let framesScanned = 0;

  function scan(win, frame, depth) {
    const { document: doc, navigator: nav } = win;
    const add = (category, name, detail) => findings.push({ severity: SEVERITY[category], category, name, detail, frame });
    const isNative = fn => /\{\s*\[native code\]\s*\}$/.test(win.Function.prototype.toString.call(fn));

    // What automation says about itself.
    if (nav.webdriver) add('webdriver', 'navigator.webdriver', 'true');
    if (/HeadlessChrome/.test(nav.userAgent)) add('headless', 'navigator.userAgent', 'contains HeadlessChrome');

    // Globals left by automation tools and by this plugin.
    for (const [rootName, root] of [['window', win], ['document', doc]]) {
      for (const name of win.Object.getOwnPropertyNames(root)) {
        if (ours.test(name)) add('plugin-footprint', `${rootName}.${name}`, 'added by AgenticHuman (F9 pause)');
        else if (marker.test(name)) add('leaked-global', `${rootName}.${name}`, 'automation marker');
      }
    }
    for (const [selector, what] of [['#__agentic_human_cursor', 'drawn cursor'], ['#__agentic_human_badge', 'message'], ['.__agentic_human_ghost', 'second cursor'], ['.__agentic_human_fog', 'cover']])
      if (doc.querySelector(selector)) add('plugin-footprint', selector, `${what} element added by AgenticHuman`);

    // Real navigator values are native getters on the prototype.
    for (const name of win.Object.getOwnPropertyNames(nav))
      add('descriptor', `navigator.${name}`, 'own property on the navigator instance');
    for (const name of ['webdriver', 'userAgent', 'languages', 'plugins', 'platform', 'hardwareConcurrency']) {
      const d = win.Object.getOwnPropertyDescriptor(win.Navigator.prototype, name);
      if (!d) add('descriptor', `Navigator.prototype.${name}`, 'missing');
      else if (!d.get || !isNative(d.get)) add('descriptor', `Navigator.prototype.${name}`, 'non-native getter');
    }
    const functions = {
      'Function.prototype.toString': win.Function.prototype.toString,
      'Object.getOwnPropertyDescriptor': win.Object.getOwnPropertyDescriptor,
      'navigator.permissions.query': nav.permissions && nav.permissions.query,
      'HTMLCanvasElement.prototype.toDataURL': win.HTMLCanvasElement && win.HTMLCanvasElement.prototype.toDataURL,
      'EventTarget.prototype.addEventListener': win.EventTarget && win.EventTarget.prototype.addEventListener,
    };
    for (const [name, fn] of Object.entries(functions))
      if (fn && !isNative(fn)) add('non-native-function', name, 'replaced or wrapped');

    Array.from(doc.scripts).forEach((script, i) => {
      if (/^(chrome-extension|moz-extension|file):/.test(script.src)) add('injected-script', `script[${i}]`, script.src);
      else if (marker.test(script.textContent || '')) add('injected-script', `script[${i}]`, 'mentions an automation marker');
    });

    Array.from(doc.querySelectorAll('iframe, frame')).forEach((element, i) => {
      const path = `${frame} > frame[${i}]`;
      let child = null;
      try {
        // A frame from another origin throws here, or has no document to give.
        child = element.contentWindow && element.contentWindow.document && element.contentWindow;
      } catch (e) {}
      if (!child || depth >= MAX_DEPTH) {
        findings.push({ severity: 'info', category: 'uninspectable-frame', name: path, frame: path,
          detail: `${child ? 'nested too deep' : 'cross-origin'}, not inspected: ${element.src || '(no src)'}` });
        return;
      }
      framesScanned++;
      scan(child, path, depth + 1);
    });
  }

  scan(top, 'top', 0);
  const bySeverity = { high: [], medium: [], info: [] };
  for (const f of findings) bySeverity[f.severity].push(`${f.name}${f.frame === 'top' || f.category === 'uninspectable-frame' ? '' : ` (${f.frame})`}: ${f.detail}`);

  return {
    url: top.location.href,
    webdriver: top.navigator.webdriver,
    userAgent: top.navigator.userAgent,
    framesScanned,
    clean: findings.length === 0,
    bySeverity,
    findings,
    note: 'Cross-origin frames and shadow-root frames are not inspected. Event listeners cannot be listed from the page. A clean result does not mean a site cannot tell.',
  };
}

/** Plant fake traces, check the audit reports each one, then remove them. */
function selfTest(audit, scope) {
  const win = scope || globalThis;
  const nav = win.navigator;
  if (win.Object.getOwnPropertyDescriptor(nav, 'webdriver')) return { passed: false, error: 'navigator.webdriver is already overridden' };
  win.__selenium_selftest = 1;
  win.Object.defineProperty(nav, 'webdriver', { get: () => true, configurable: true });
  try {
    const names = audit(win).findings.map(f => f.name);
    const expected = ['navigator.webdriver', 'window.__selenium_selftest'];
    const missed = expected.filter(n => !names.includes(n));
    return { passed: missed.length === 0, planted: expected, missed };
  } finally {
    delete win.__selenium_selftest;
    delete nav.webdriver;
  }
}

/** Source for browser_evaluate. */
const auditSource = () => `() => (${auditPage.toString()})()`;
const selfTestSource = () => `() => (${selfTest.toString()})(${auditPage.toString()})`;

module.exports = { auditPage, selfTest, auditSource, selfTestSource };
