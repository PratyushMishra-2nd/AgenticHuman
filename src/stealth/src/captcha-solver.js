'use strict';

const { findCaptcha } = require('./captcha-detector');
const { PROVIDERS, SolverError, requestToken } = require('./providers');
const { injectToken } = require('./token-injector');

const defaultLogger = (entry) => console.info('[captcha]', JSON.stringify(entry));

// Ignores query and hash, which single-page apps rewrite freely.
const documentOf = (url) => url.split(/[?#]/)[0];

/** Maps any failure to a reason code, keeping the API key out of everything returned. */
function describeError(err, apiKey) {
  const clean = (text) => String(text).split(apiKey).join('[redacted]');
  if (err instanceof SolverError) return { reason: clean(err.message) };
  const code = err.response?.data?.errorCode;
  if (code) return { reason: clean(code) };
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') return { reason: 'timeout' };
  return { reason: err.isAxiosError ? 'request-failed' : 'page-error', detail: clean(err.message) };
}

/**
 * Detects, solves and injects a CAPTCHA token. It does not submit forms itself, but a
 * site's own callback may do so; pass triggerCallback: false to prevent that.
 * @returns {Promise<{ok: true, type: string, token: string, callbackInvoked: boolean}
 *   | {ok: false, reason: string, detail?: string}>}
 */
async function solveCaptcha({
  page,
  provider,
  apiKey,
  timeoutMs = 120000,
  pollIntervalMs = 3000,
  triggerCallback = true,
  logger = defaultLogger,
  baseUrl,
} = {}) {
  const name = String(provider || process.env.CAPTCHA_PROVIDER || 'none').trim().toLowerCase();
  const key = apiKey || process.env.CAPTCHA_API_KEY;
  const known = Object.hasOwn(PROVIDERS, name);
  let type = null;

  // Only reason codes are logged: never the key, the token or an error object.
  const log = (result, reason) => {
    // An unrecognised value might be a key pasted into the wrong variable.
    const label = known || name === 'none' ? name : 'unknown';
    const entry = { timestamp: new Date().toISOString(), type, provider: label, result };
    if (reason) entry.reason = reason;
    try {
      logger(entry);
    } catch {
      // A broken logger must not discard a solved token.
    }
  };
  const fail = (reason, detail) => {
    log('failed', reason);
    return detail ? { ok: false, reason, detail } : { ok: false, reason };
  };

  if (name === 'none' || !key) return fail('not-configured');
  if (!known) return fail('unknown-provider');

  const deadline = Date.now() + timeoutMs;
  try {
    const { result: detection, frame } = await findCaptcha(page);
    type = detection.type;
    if (!type) return fail('not-found');
    if (detection.unsupported) return fail('unsupported-variant', detection.unsupported);
    if (!detection.siteKey) return fail('no-sitekey');

    const before = documentOf(frame.url());
    const token = await requestToken({
      provider: name,
      apiKey: key,
      type,
      siteKey: detection.siteKey,
      url: detection.frameUrl || detection.pageUrl,
      baseUrl,
      pollIntervalMs,
      deadline,
    });
    // A token is bound to the page it was solved for.
    if (frame.isDetached() || documentOf(frame.url()) !== before) return fail('page-changed');

    const injected = await injectToken(frame, detection, token, triggerCallback);
    if (!injected.fields && !injected.callbackInvoked) return fail('injection-target-not-found');
    log('solved');
    return { ok: true, type, token, callbackInvoked: injected.callbackInvoked };
  } catch (err) {
    const { reason, detail } = describeError(err, key);
    return fail(reason, detail);
  }
}

module.exports = { solveCaptcha };
