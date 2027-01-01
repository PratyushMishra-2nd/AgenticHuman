'use strict';

// Explicit-render widgets (grecaptcha/hcaptcha/turnstile .render(el, { callback }))
// expose no way to read the callback back, so it has to be recorded as it is passed in.
const REGISTRY_KEY = 'browser-stealth.callbacks';

// Runs in the page before any site script. Must stay self-contained.
function captureRenderCallbacks(registryKey) {
  const registry = [];
  Object.defineProperty(window, Symbol.for(registryKey), { value: registry });
  const trapped = new WeakSet();

  const wrap = (render) => {
    if (typeof render !== 'function') return render;
    return function (container, params, ...rest) {
      if (params && params.callback) {
        registry.push({ container, sitekey: params.sitekey, callback: params.callback });
      }
      return render.call(this, container, params, ...rest);
    };
  };

  const trapRender = (api) => {
    if (!api || (typeof api !== 'object' && typeof api !== 'function') || trapped.has(api)) return;
    trapped.add(api);
    let current = wrap(api.render);
    try {
      Object.defineProperty(api, 'render', {
        configurable: true,
        enumerable: true,
        get: () => current,
        set: (render) => {
          current = wrap(render);
        },
      });
    } catch {
      // Frozen or non-configurable API object: leave it untouched.
    }
  };

  // These two call their onload callback while their script is still running, so the
  // object has to be trapped at the moment it is assigned.
  for (const name of ['grecaptcha', 'hcaptcha']) {
    let value = window[name];
    trapRender(value);
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: false,
      get: () => value,
      set: (next) => {
        value = next;
        trapRender(next);
      },
    });
  }

  // Turnstile refuses to start if window.turnstile exists at all, even as undefined, so
  // wrap it after its script has run. This fires before its deferred onload callback.
  document.addEventListener(
    'load',
    (event) => {
      if (event.target instanceof HTMLScriptElement) trapRender(window.turnstile);
    },
    true,
  );
}

/** Applies to every page and frame of the context, from the next navigation on. */
function installCallbackCapture(context) {
  return context.addInitScript(captureRenderCallbacks, REGISTRY_KEY);
}

module.exports = { installCallbackCapture, REGISTRY_KEY };
