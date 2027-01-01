'use strict';

const { chromium } = require('playwright');
const { createStealthLauncher, trackEvasions } = require('./stealth-plugins');
const { installCallbackCapture } = require('./callback-capture');

const BASE_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-dev-shm-usage',
];

const UA_PLATFORMS = {
  win32: 'Windows NT 10.0; Win64; x64',
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  linux: 'X11; Linux x86_64',
};

/** Maps 'true' | 'false' | 'new' (or a boolean) to Playwright launch options. */
function headlessOptions(value) {
  const mode = String(value ?? 'new').trim().toLowerCase();
  if (mode === 'false') return { headless: false };
  if (mode === 'true') return { headless: true };
  // Playwright selects Chrome's "new" headless mode through the chromium channel.
  return { headless: true, channel: 'chromium' };
}

/** Built from the launched browser's version, so it never goes stale. */
function userAgentFor(version, stealth) {
  // The stealth plugin presents Linux as Windows; keep both layers in agreement.
  const host = stealth && process.platform === 'linux' ? 'win32' : process.platform;
  const platform = UA_PLATFORMS[host] || UA_PLATFORMS.linux;
  const major = version.split('.')[0];
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function proxyFromEnv() {
  const { PROXY_SERVER: server, PROXY_USERNAME: username, PROXY_PASSWORD: password } = process.env;
  return server ? { server, username: username || undefined, password: password || undefined } : null;
}

/**
 * Launches Chromium and opens one blank page. Does not navigate anywhere.
 * @param {object} [options]
 * @param {boolean} [options.stealth=true]    Apply the stealth plugin.
 * @param {boolean} [options.container=false] Disable the sandbox (--no-sandbox).
 * @param {boolean|string} [options.headless] Overrides process.env.HEADLESS.
 * @param {{width:number,height:number}} [options.viewport]
 * @param {string} [options.executablePath]   Use a specific Chromium binary.
 * @param {{server:string,username?:string,password?:string}|null} [options.proxy]
 *   Defaults to the PROXY_* variables; null forces a direct connection.
 * @param {string} [options.userAgent]
 * @param {string} [options.locale='en-US']
 * @param {string} [options.timezoneId]
 * @param {string|object} [options.storageState] Restore a saved session.
 * @param {object} [options.contextOptions]   Extra Playwright context options.
 * @param {boolean} [options.captureCallbacks=true] Record render() callbacks for the solver.
 * @returns {Promise<{browser, context, page}>}
 */
async function launchStealthBrowser(options = {}) {
  const {
    stealth = true,
    container = false,
    headless = process.env.HEADLESS || 'new',
    viewport = { width: 1920, height: 1080 },
    executablePath,
    proxy = proxyFromEnv(),
    userAgent,
    locale = 'en-US',
    timezoneId,
    storageState,
    contextOptions = {},
    captureCallbacks = true,
  } = options;

  // Never fall back to a direct connection when a proxy was asked for.
  if (proxy && !proxy.server) throw new Error('proxy.server is required');

  const args = [...BASE_ARGS];
  if (container) args.push('--no-sandbox');
  // Stops WebRTC from revealing the real address around the proxy. Full Chromium reads
  // the first switch and the headless shell reads the second.
  if (proxy) {
    args.push('--webrtc-ip-handling-policy=disable_non_proxied_udp');
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  }

  const plugins = stealth ? createStealthLauncher({ locale, userAgent }) : null;
  const browser = await (plugins ? plugins.launcher : chromium).launch({
    ...headlessOptions(headless),
    args,
    // Playwright adds --no-sandbox itself unless the sandbox is requested.
    chromiumSandbox: !container,
    executablePath,
  });

  try {
    const agent = userAgent || userAgentFor(browser.version(), stealth);
    plugins?.setUserAgent(agent);
    const evasionsApplied = plugins ? trackEvasions(plugins.launcher) : async () => {};

    const context = await browser.newContext({
      ...contextOptions,
      viewport,
      userAgent: agent,
      locale,
      timezoneId,
      storageState,
      proxy: proxy || undefined,
    });
    if (captureCallbacks) await installCallbackCapture(context);

    const openPage = context.newPage.bind(context);
    context.newPage = async () => {
      const opened = await openPage();
      await evasionsApplied();
      return opened;
    };
    const page = await context.newPage();
    return { browser, context, page };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

module.exports = { launchStealthBrowser };
