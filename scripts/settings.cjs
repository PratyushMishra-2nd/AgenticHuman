'use strict';
// Options shared by the proxy, the page layer and the command line.
// Set them before starting the client, for example:
//   AGENTIC_HUMAN_ARGS="--allow-host staging.example.org --ignore-hours"

const DEFAULT_HOSTS = ['example.com', 'localhost', '127.0.0.1', '[::1]'];
const LOCAL_SCHEMES = new Set(['about:', 'chrome-error:']); // no site behind them. data: can load outside addresses

function parseArgs(argv) {
  const out = { allowHosts: [], ignoreHours: false, headless: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=', 2);
    if (flag === '--allow-host') {
      const value = inline ?? argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--allow-host needs a host name');
      out.allowHosts.push(value.toLowerCase());
    } else if (flag === '--ignore-hours') out.ignoreHours = true;
    else if (flag === '--headless') out.headless = true;
  }
  return out;
}

function loadSettings(env = process.env, argv = []) {
  const fromEnv = String(env.AGENTIC_HUMAN_ARGS || '').split(/\s+/).filter(Boolean);
  const parsed = parseArgs([...fromEnv, ...argv]);
  return {
    ...parsed,
    headless: parsed.headless || /^(1|true)$/i.test(env.PLAYWRIGHT_MCP_HEADLESS || ''),
    hosts: [...DEFAULT_HOSTS, ...parsed.allowHosts],
  };
}

/** Exact host names, or "*.example.org" for its subdomains. */
function isAllowedUrl(input, hosts = DEFAULT_HOSTS) {
  let text = String(input || '').trim();
  // Same guess Playwright MCP makes for an address typed without a scheme.
  if (!/^([a-z][a-z0-9+.-]*:\/\/|about:|data:|chrome-error:|blob:|javascript:|file:)/i.test(text))
    text = `${/^localhost\b/i.test(text) ? 'http' : 'https'}://${text}`;
  let url;
  try {
    url = new URL(text);
    if (url.protocol === 'blob:') url = new URL(url.pathname);
  } catch {
    return false;
  }
  if (LOCAL_SCHEMES.has(url.protocol)) return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return hosts.some(h => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h));
}

// The address comes from a page or the agent, so only a plain host name goes into a command.
const hostToAdd = url => {
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname;
    return /^[a-z0-9.-]+$/i.test(host) ? host : '<host>';
  } catch { return '<host>'; }
};
const refusal = url => `"${url}" is not on the allowed host list. Only the user can add a site, ` +
  `in a terminal: agentic-human site ${hostToAdd(url)}. No restart is needed.`;

module.exports = { DEFAULT_HOSTS, parseArgs, loadSettings, isAllowedUrl, refusal };
