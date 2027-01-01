'use strict';

const { chromium } = require('playwright');
const { addExtra } = require('playwright-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const UserAgentOverride = require('puppeteer-extra-plugin-stealth/evasions/user-agent-override');
const NavigatorLanguages = require('puppeteer-extra-plugin-stealth/evasions/navigator.languages');

/**
 * Builds a private playwright-extra instance per launch, so locale and user agent
 * can be configured and nothing leaks into other users of playwright-extra.
 */
function createStealthLauncher({ locale, userAgent }) {
  const launcher = addExtra(chromium);
  const stealth = StealthPlugin();
  // These two ignore the context's settings unless configured explicitly.
  stealth.enabledEvasions.delete('user-agent-override');
  stealth.enabledEvasions.delete('navigator.languages');

  const languages = [...new Set([locale, locale.split('-')[0]])];
  const uaOverride = UserAgentOverride({
    locale: languages.join(','),
    maskLinux: !userAgent,
  });
  launcher.use(stealth);
  launcher.use(NavigatorLanguages({ languages }));
  launcher.use(uaOverride);

  return {
    launcher,
    // Called after launch, once the version-derived default user agent is known.
    setUserAgent: (value) => {
      uaOverride.opts.userAgent = value;
    },
  };
}

/** Wraps a page so the CDP calls a plugin makes can be awaited. */
function recordSends(page, sends) {
  return new Proxy(page, {
    get(target, prop) {
      if (prop !== '_client') return Reflect.get(target, prop);
      const client = target._client();
      return () => ({
        send: (method, params) => {
          // The user-agent evasion never awaits this, so a rejection must be handled here.
          const sent = client.send(method, params).catch(() => {});
          sends.push(sent);
          return sent;
        },
      });
    },
  });
}

/**
 * playwright-extra fires onPageCreated without awaiting it. Track that work so a page
 * is only handed out once the evasions are in place. Call after launch.
 * @returns {() => Promise<void>} resolves when all pending evasions have been applied
 */
function trackEvasions(launcher) {
  const pending = new Set();
  for (const plugin of launcher.plugins.list) {
    if (typeof plugin.onPageCreated !== 'function') continue;
    const original = plugin.onPageCreated.bind(plugin);
    plugin.onPageCreated = (page) => {
      const sends = [];
      const work = original(recordSends(page, sends));
      const settled = Promise.resolve(work)
        .then(() => Promise.all(sends))
        .catch(() => {}) // playwright-extra reports the failure from `work` itself
        .finally(() => pending.delete(settled));
      pending.add(settled);
      return work;
    };
  }
  return async () => {
    await Promise.all(pending);
  };
}

module.exports = { createStealthLauncher, trackEvasions };
