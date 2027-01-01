'use strict';
// The only door to the vendored browser-stealth module (src/stealth). Loaded when
// automation mode needs it and not before, so the default mode never touches its packages.
const { readFacts } = require('./in-page.cjs');

const MODULE = '../src/stealth/src';
// Providers let a token live for about two minutes. An older one is refused by the site.
const TOKEN_LIFE_MS = 110_000;
const CALLBACK_LABEL = 'CAPTCHA callback';

const { peerDependencies } = require('../package.json');
const MISSING = 'its packages are not installed. They are optional. Install agentic-human with npm (a Claude Code plugin cannot load them), then run: ' +
  `npm install -g ${Object.entries(peerDependencies).map(([name, version]) => `"${name}@${version}"`).join(' ')}`;

const loadStealth = () => require(MODULE);

/** Does solving this widget make the page run code of its own? Looks only, runs nothing. */
async function hasCallback(page) {
  const { findCaptcha } = require(`${MODULE}/captcha-detector`);
  const { REGISTRY_KEY } = require(`${MODULE}/callback-capture`);
  const { result, frame } = await findCaptcha(page);
  if (result.callbackName) return true;
  return frame.evaluate(({ selector, siteKey, registry }) => {
    const widget = selector ? document.querySelector(selector) : null;
    return typeof widget?.callback === 'function' || (window[Symbol.for(registry)] || []).some(e => !e.sitekey || e.sitekey === siteKey);
  }, { selector: result.elementSelector, siteKey: result.siteKey, registry: REGISTRY_KEY });
}

/** The form around the widget, read the same way as the form around a button. */
async function callbackFacts(page) {
  const { findCaptcha } = require(`${MODULE}/captcha-detector`);
  const { result, frame } = await findCaptcha(page);
  return frame.locator(result.elementSelector || 'body').first().evaluate(readFacts, { action: 'captcha' });
}

/**
 * Runs the page's callback with a token that was solved earlier, so nothing is paid twice.
 * Only call this after the user approved it. false: the widget is not the one it was solved for.
 */
async function fireCallback(page, { type, token, siteKey }) {
  const { findCaptcha } = require(`${MODULE}/captcha-detector`);
  const { injectToken } = require(`${MODULE}/token-injector`);
  const { result, frame } = await findCaptcha(page);
  if (result.type !== type || result.siteKey !== siteKey) return false;
  return (await injectToken(frame, result, token, true)).callbackInvoked;
}

const defaultSolver = {
  detectCaptcha: page => loadStealth().detectCaptcha(page),
  solveCaptcha: options => loadStealth().solveCaptcha(options),
  hasCallback, callbackFacts, fireCallback,
};

module.exports = { defaultSolver, loadStealth, MISSING, TOKEN_LIFE_MS, CALLBACK_LABEL };
