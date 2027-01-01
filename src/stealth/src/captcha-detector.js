'use strict';

const { REGISTRY_KEY } = require('./callback-capture');

// The providers' own frames are never where the host page's widget lives.
const PROVIDER_FRAME =
  /^https?:\/\/([\w-]+\.)*(google\.com\/recaptcha|recaptcha\.net\/recaptcha|hcaptcha\.com|challenges\.cloudflare\.com)/i;

// Runs inside a frame. Must stay self-contained.
function scanDocument(registryKey) {
  // Order matters: hCaptcha and Turnstile widgets also carry data-sitekey and
  // compatibility fields, so the generic reCAPTCHA selectors must come last.
  const signatures = [
    ['turnstile', ['.cf-turnstile', 'iframe[src*="challenges.cloudflare.com"]', '[name="cf-turnstile-response"]']],
    ['hcaptcha', ['.h-captcha', 'iframe[src*="hcaptcha"]', '[name="h-captcha-response"]']],
    ['recaptcha', ['.g-recaptcha', 'iframe[src*="recaptcha"]', '[data-sitekey]', '#g-recaptcha-response']],
  ];
  const registry = window[Symbol.for(registryKey)] || [];
  const parseUrl = (src) => {
    try {
      return new URL(src, location.href);
    } catch {
      return null;
    }
  };
  const keyFromIframe = (type, src) => {
    const url = parseUrl(src);
    if (!url) return null;
    if (type === 'recaptcha') return url.searchParams.get('k');
    if (type === 'hcaptcha') {
      return url.searchParams.get('sitekey') || new URLSearchParams(url.hash.slice(1)).get('sitekey');
    }
    return url.pathname.split('/').find((part) => /^[0-3]x[\w-]{10,}$/.test(part)) || null;
  };
  // render() takes an element, an element id or a CSS selector.
  const nodeOf = (container) => {
    if (typeof container !== 'string') return container;
    try {
      return document.getElementById(container) || document.querySelector(container);
    } catch {
      return null;
    }
  };
  const keyFromRender = (element) => {
    for (const { container, sitekey } of registry) {
      const node = nodeOf(container);
      if (node?.contains?.(element)) return sitekey || null;
    }
    return null;
  };
  const cssPath = (element) => {
    const parts = [];
    for (let el = element; el && el !== document.documentElement; el = el.parentElement) {
      if (el.id) return [`#${CSS.escape(el.id)}`, ...parts].join(' > ');
      const twins = Array.from(el.parentNode.children).filter((c) => c.tagName === el.tagName);
      parts.unshift(`${el.tagName.toLowerCase()}:nth-of-type(${twins.indexOf(el) + 1})`);
    }
    return ['html', ...parts].join(' > ');
  };

  const scripts = Array.from(document.scripts, (s) => parseUrl(s.src))
    .filter((url) => url && /\/recaptcha\/(api|enterprise)\.js$/.test(url.pathname));
  const enterprise =
    scripts.some((url) => url.pathname.endsWith('enterprise.js')) ||
    !!document.querySelector('iframe[src*="recaptcha/enterprise/"]');
  const scoreKey = scripts
    .map((url) => url.searchParams.get('render'))
    .find((value) => value && value !== 'explicit' && value !== 'onload');
  const hasCheckbox = !!document.querySelector('.g-recaptcha, iframe[src*="size=normal"], iframe[src*="size=compact"]');

  for (const [type, selectors] of signatures) {
    const elements = selectors.flatMap((s) => Array.from(document.querySelectorAll(s)));
    if (!elements.length) continue;

    let widget = elements[0];
    let siteKey = null;
    for (const el of elements) {
      const holder = el.closest('[data-sitekey]');
      const key =
        holder?.getAttribute('data-sitekey') ||
        (el.tagName === 'IFRAME' ? keyFromIframe(type, el.getAttribute('src')) : null) ||
        keyFromRender(el);
      if (key) {
        widget = holder || el;
        siteKey = key;
        break;
      }
    }

    const callbackName =
      widget.getAttribute('data-callback') ||
      (typeof widget.callback === 'function' && window[widget.callback.name] === widget.callback
        ? widget.callback.name
        : null);
    const found = { type, siteKey, elementSelector: cssPath(widget) };
    if (callbackName) found.callbackName = callbackName;

    if (type === 'recaptcha') {
      const frameIn = widget.tagName === 'IFRAME' ? widget : widget.querySelector('iframe');
      // data-callback alone says nothing about visibility: checkbox widgets use it too.
      const invisible =
        widget.getAttribute('data-size') === 'invisible' ||
        widget.matches('button.g-recaptcha, input.g-recaptcha') ||
        /[?&]size=invisible/.test(frameIn?.getAttribute('src') || '');
      if (enterprise) found.unsupported = 'recaptcha-enterprise';
      else if (scoreKey && !hasCheckbox) Object.assign(found, { unsupported: 'recaptcha-v3', siteKey: scoreKey });
      else if (invisible) found.type = 'recaptcha-invisible';
    }
    return found;
  }

  // Score-based reCAPTCHA can be on the page without any widget element.
  if (enterprise) return { type: 'recaptcha', siteKey: scoreKey || null, unsupported: 'recaptcha-enterprise' };
  if (scoreKey) return { type: 'recaptcha', siteKey: scoreKey, unsupported: 'recaptcha-v3' };
  return null;
}

/** Like detectCaptcha, but also returns the Frame that holds the widget. */
async function findCaptcha(page) {
  const pageUrl = page.url();
  const main = page.mainFrame();
  const matches = [];
  for (const frame of page.frames()) {
    if (frame !== main && PROVIDER_FRAME.test(frame.url())) continue;
    let found;
    try {
      found = await frame.evaluate(scanDocument, REGISTRY_KEY);
    } catch (err) {
      if (frame === main) throw err;
      continue; // child frames can detach mid-scan
    }
    if (!found) continue;
    const result = { pageUrl, ...found };
    if (frame !== main && /^https?:/.test(frame.url())) result.frameUrl = frame.url();
    const score = (found.unsupported ? 0 : 2) + (found.siteKey ? 1 : 0);
    matches.push({ result, frame, score });
  }
  // Stable sort: among equals the top-level document wins.
  matches.sort((a, b) => b.score - a.score);
  return matches[0] || { result: { type: null, siteKey: null, pageUrl }, frame: main };
}

/**
 * Detects a CAPTCHA widget in the page or any of its frames. Does not solve anything.
 * @param {import('playwright').Page} page
 * @returns {Promise<{type: 'recaptcha'|'recaptcha-invisible'|'hcaptcha'|'turnstile'|null,
 *   siteKey: string|null, pageUrl: string, frameUrl?: string, elementSelector?: string,
 *   callbackName?: string, unsupported?: 'recaptcha-v3'|'recaptcha-enterprise'}>}
 */
async function detectCaptcha(page) {
  return (await findCaptcha(page)).result;
}

module.exports = { detectCaptcha, findCaptcha };
