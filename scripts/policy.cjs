'use strict';
// The user's rules, in one JSON file that is read again whenever it changes.
// Default place: ~/.agentic-human/config.json, or AGENTIC_HUMAN_CONFIG.
// The file belongs to the user: no tool offered to the agent can write it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSettings } = require('./settings.cjs');
const { riskOf, fold } = require('./risk.cjs');

const DEFAULTS = {
  // "host": { access: "write" | "read" | "deny", allow: [], ask: [], deny: [], writes: [], pace }
  // Rules are a kind (payment, destructive, message, commit) or a label, "*" matches anything.
  sites: {},
  writeGuard: 'ask', // requests that change something and nobody approved: ask | block | off
  approvals: 'auto', // auto: in the client if it can ask, else a local window | client | window
  approvalTimeoutSec: 600,
  pace: 'adaptive', // adaptive | calm | normal | fast | instant
  personality: 'steady', // steady | careful | brisk | relaxed
  seed: null, // a number makes every path and pause repeatable
  typos: false,
  focus: 'approval', // bring the window forward: approval | always | never
  schedule: { workingHours: false, gaps: false, warmup: false },
  reactionMs: 0, // your time in the stop drill: risky clicks leave you at least this long to stop them
  clutch: [], // kinds that need the user to hold the clutch, for example ["payment"]
  overlays: { cursor: true, ink: true, ghosts: true, fog: true, flinch: true },
  reviewer: null, // { command: [..] , mode: "advise" | "decide" }
  record: true, // keep an action log
  webSockets: false, // also hold typed text that leaves over a WebSocket. Replaces the page's WebSocket object
  video: false, // a .webm of each tab, in the log folder. It can show private data
  screenshots: false, // pictures before and after approved actions, in the log. They can show private data
  automationMode: false, // start the browser from src/stealth, and let a CAPTCHA provider try before the user is asked
  captchaProvider: 'none', // none | 2captcha | capsolver | anticaptcha
  captchaApiKey: '',
  captchaDailyLimit: 10, // paid attempts a day, all sessions together. After that the user is asked
  proxy: null, // { server, username, password }, in automation mode
  headless: 'new', // new | true | false, in automation mode. Without a window you cannot take over
};
const CHOICES = {
  writeGuard: ['ask', 'block', 'off'], approvals: ['auto', 'client', 'window'],
  pace: ['adaptive', 'calm', 'normal', 'fast', 'instant'], personality: ['steady', 'careful', 'brisk', 'relaxed'],
  focus: ['approval', 'always', 'never'], captchaProvider: ['none', '2captcha', 'capsolver', 'anticaptcha'], headless: ['new', 'true', 'false'],
};
const ACCESS = ['write', 'read', 'deny'];
const KINDS = ['payment', 'destructive', 'message', 'commit'];

const configFile = (env = process.env) =>
  env.AGENTIC_HUMAN_CONFIG || path.join(env.AGENTIC_HUMAN_HOME || path.join(os.homedir(), '.agentic-human'), 'config.json');

function validate(raw, where = 'config') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}: expected a JSON object`);
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS) && key !== '$schema') throw new Error(`${where}: unknown setting "${key}"`);
  for (const [key, values] of Object.entries(CHOICES))
    if (key in raw && !values.includes(raw[key])) throw new Error(`${where}: "${key}" must be one of ${values.join(', ')}`);
  for (const [host, rule] of Object.entries(raw.sites || {})) {
    if (rule.access && !ACCESS.includes(rule.access)) throw new Error(`${where}: access for ${host} must be one of ${ACCESS.join(', ')}`);
    for (const list of ['allow', 'ask', 'deny', 'writes'])
      if (rule[list] && !Array.isArray(rule[list])) throw new Error(`${where}: "${list}" for ${host} must be a list`);
  }
  if ('automationMode' in raw && typeof raw.automationMode !== 'boolean') throw new Error(`${where}: "automationMode" must be true or false`);
  if ('captchaApiKey' in raw && typeof raw.captchaApiKey !== 'string') throw new Error(`${where}: "captchaApiKey" must be text`);
  if ('captchaDailyLimit' in raw && !(Number.isInteger(raw.captchaDailyLimit) && raw.captchaDailyLimit >= 0)) throw new Error(`${where}: "captchaDailyLimit" must be a whole number, 0 or more`);
  // The value is left out of the message: it can hold a password.
  if (raw.proxy && (typeof raw.proxy.server !== 'string' || !raw.proxy.server || ['username', 'password'].some(k => raw.proxy[k] !== undefined && typeof raw.proxy[k] !== 'string')))
    throw new Error(`${where}: "proxy" needs a server, and username and password as text`);
  if (raw.reviewer && !['advise', 'decide'].includes(raw.reviewer.mode)) throw new Error(`${where}: reviewer.mode must be advise or decide`);
  return {
    ...DEFAULTS, ...raw,
    schedule: { ...DEFAULTS.schedule, ...raw.schedule }, overlays: { ...DEFAULTS.overlays, ...raw.overlays },
  };
}

/** The automation settings. What the file leaves at its default can come from the environment. */
function automation(rules, env = process.env) {
  const from = name => String(env[name] || '').trim();
  return {
    on: rules.automationMode,
    provider: rules.captchaProvider !== 'none' ? rules.captchaProvider : from('CAPTCHA_PROVIDER').toLowerCase() || 'none',
    apiKey: rules.captchaApiKey || from('CAPTCHA_API_KEY'),
    proxy: rules.proxy || (from('PROXY_SERVER') ? { server: from('PROXY_SERVER'), username: from('PROXY_USERNAME') || undefined, password: env.PROXY_PASSWORD || undefined } : null),
    headless: rules.headless !== 'new' ? rules.headless : from('HEADLESS').toLowerCase() || 'new',
  };
}
const canSolve = a => a.on && a.provider !== 'none' && !!a.apiKey;

const glob = pattern => new RegExp(`^${String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
const hostMatches = (pattern, host) => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : pattern === host);

class Policy {
  constructor({ env = process.env, config = null } = {}) {
    this.env = env;
    this.file = config ? null : configFile(env);
    this.fixed = config && validate(config);
    this.stamp = undefined;
  }

  /** Current rules. A damaged file throws: guessing could open something the user closed. */
  get rules() {
    if (this.fixed) return this.fixed;
    let stamp = null;
    try {
      const s = fs.statSync(this.file);
      stamp = `${s.mtimeMs}:${s.size}`;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (stamp !== this.stamp) {
      this.current = validate(stamp ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}, this.file);
      this.stamp = stamp;
    }
    return this.current;
  }

  get settings() { return loadSettings(this.env); }

  /** Hosts the browser may open: the start-up list plus every site in the file that is not denied. */
  get hosts() {
    const sites = Object.entries(this.rules.sites);
    const denied = sites.filter(([, r]) => r.access === 'deny').map(([h]) => h);
    return [...this.settings.hosts, ...sites.filter(([, r]) => r.access !== 'deny').map(([h]) => h.toLowerCase())]
      .filter(h => !denied.includes(h));
  }

  site(host) {
    const found = Object.entries(this.rules.sites).filter(([h]) => hostMatches(h.toLowerCase(), host));
    // The most exact entry wins.
    return found.sort((a, b) => b[0].length - a[0].length)[0]?.[1] || {};
  }

  /** What the file says about an action: allow, ask, deny or null. The strictest match wins. */
  ruling(host, { kind, labels }) {
    const site = this.site(host);
    const label = rule => labels.some(l => l && glob(fold(rule)).test(fold(l)));
    // "OK" allowed in one place must not cover an "OK" that pays: for those, only the kind itself counts.
    const grave = kind === 'payment' || kind === 'destructive';
    const matches = list => (site[list] || []).some(rule => rule === kind || (!(grave && list === 'allow') && label(rule)));
    if (site.access === 'deny') return 'deny';
    return ['deny', 'ask', 'allow'].find(matches) || null;
  }

  /** Paths the user lets this site write to without asking, such as autosave. */
  writeAllowed(host, pathname) {
    return (this.site(host).writes || []).some(p => glob(p).test(pathname));
  }

  /** Adds one site rule. Only called after the user agreed outside the page. */
  remember(host, list, rule) {
    if (this.fixed) return;
    // A page chooses its own labels. One called "*" or "message" must not become a rule for everything.
    if (list !== 'access' && list !== 'writes' && (rule.includes('*') || KINDS.includes(rule.toLowerCase()))) return;
    if (list === 'writes' && rule.includes('*')) return;
    const raw = this.raw();
    const site = ((raw.sites ||= {})[host] ||= {});
    if (list === 'access') site.access = rule;
    else site[list] = [...new Set([...(site[list] || []), rule])];
    this.save(raw);
  }

  /** Changes one setting. Only the command line calls this. */
  set(key, value) { this.save({ ...this.raw(), [key]: value }); }

  raw() { return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; }
  save(raw) {
    validate(raw, this.file);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 }); // it can hold a key
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Policy, DEFAULTS, validate, automation, canSolve, configFile, glob, riskOf };
