'use strict';

const { REGISTRY_KEY } = require('./callback-capture');

// Runs inside the widget's frame. Must stay self-contained.
function injectInFrame({ token, type, siteKey, elementSelector, callbackName, triggerCallback, registryKey }) {
  const selector = {
    hcaptcha: '[name="h-captcha-response"]',
    turnstile: '[name="cf-turnstile-response"]',
  }[type] || '#g-recaptcha-response, [name="g-recaptcha-response"]';

  let widget = elementSelector ? document.querySelector(elementSelector) : null;
  // The DOM may have been re-rendered while the token was being solved.
  const widgetKey = widget?.getAttribute('data-sitekey');
  if (widgetKey && widgetKey !== siteKey) widget = null;

  // Prefer this widget's own field, then its form's, then any on the page.
  let fields = [];
  for (const scope of [widget, widget?.closest('form'), document]) {
    if (!scope) continue;
    fields = Array.from(scope.querySelectorAll(selector));
    if (scope === widget && widget.matches(selector)) fields.push(widget);
    if (fields.length) break;
  }
  // hCaptcha and Turnstile can put a reCAPTCHA-compatible field beside their own.
  const compat = type.startsWith('recaptcha')
    ? []
    : fields.flatMap((f) => Array.from(f.parentElement.querySelectorAll('[name="g-recaptcha-response"]')));

  for (const field of [...fields, ...compat]) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    if (setter) setter.call(field, token);
    else field.value = token;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const asFunction = (value) => {
    if (typeof value === 'function') return value;
    return typeof value === 'string' && typeof window[value] === 'function' ? window[value] : null;
  };

  const fromRender = () => {
    const entries = (window[Symbol.for(registryKey)] || []).filter((e) => !e.sitekey || e.sitekey === siteKey);
    // render() takes an element, an element id or a CSS selector.
    const nodeOf = (container) => {
      if (typeof container !== 'string') return container;
      try {
        return document.getElementById(container) || document.querySelector(container);
      } catch {
        return null;
      }
    };
    const match = [...entries].reverse().find((e) => {
      const node = nodeOf(e.container);
      return node && widget && (node.contains(widget) || widget.contains(node));
    });
    // Without a container match, only an unambiguous entry is safe to call.
    return asFunction((match || (entries.length === 1 ? entries[0] : null))?.callback);
  };

  const fromRecaptchaConfig = () => {
    if (!type.startsWith('recaptcha')) return null;
    const queue = [[window.___grecaptcha_cfg?.clients, 0]];
    const seen = new Set();
    const found = new Set();
    while (queue.length) {
      const [node, depth] = queue.shift();
      if (!node || typeof node !== 'object' || node instanceof Node || node === window || seen.has(node)) continue;
      seen.add(node);
      if (node.sitekey === siteKey && asFunction(node.callback)) found.add(asFunction(node.callback));
      if (depth < 4) for (const child of Object.values(node)) queue.push([child, depth + 1]);
    }
    return found.size === 1 ? [...found][0] : null;
  };

  let callback = null;
  if (triggerCallback) {
    callback = asFunction(callbackName) || asFunction(widget?.callback) || fromRender() || fromRecaptchaConfig();
    // Deferred like a real widget, so a navigating callback cannot break this evaluate.
    if (callback) setTimeout(() => callback(token), 0);
    else {
      const target = widget || fields[0] || document;
      target.dispatchEvent(new CustomEvent('captcha-solved', { bubbles: true, detail: { type, token } }));
    }
  }
  return { fields: fields.length, callbackInvoked: !!callback };
}

/** Writes the token into the widget's frame and runs its callback if one can be found. */
function injectToken(frame, detection, token, triggerCallback) {
  const { type, siteKey, elementSelector, callbackName } = detection;
  return frame.evaluate(injectInFrame, {
    token,
    type,
    siteKey,
    elementSelector,
    callbackName,
    triggerCallback,
    registryKey: REGISTRY_KEY,
  });
}

module.exports = { injectToken };
