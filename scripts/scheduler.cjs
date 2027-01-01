'use strict';
// Daily caps (overall and per host), warm-up for new accounts, a quieter lunch,
// gaps between risky actions and working hours. Kept in JSON so it all survives
// restarts.
//
// Status: node scripts/scheduler.cjs <plugin data dir> [--ignore-hours]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings } = require('./settings.cjs');

const DEFAULTS = {
  limits: { profile_view: 40, invite: 15, message: 20, other: 50 }, // per local day, all hosts together
  hostLimits: {}, // { "staging.example.org": { message: 5 } }; a host without an entry uses "limits"
  delaySec: [60, 120],
  longBreak: { chance: 0.1, sec: [300, 900] },
  dedupeSec: 10,
  workDays: [1, 2, 3, 4, 5], // Sunday is 0
  workStart: '09:00',
  workEnd: '18:00',
  // Share of the daily cap that may be used up by this time of day.
  timeOfDay: [
    { from: '10:00', to: '12:00', factor: 1 }, // morning peak
    { from: '12:00', to: '13:30', factor: 0.4 }, // lunch
    { from: '14:00', to: '16:00', factor: 1 }, // afternoon peak
  ],
  offPeakFactor: 0.7,
  // Per-host caps for the first days of use. Day 1 is the first counted action.
  warmup: [{ untilDay: 7, factor: 0.3 }, { untilDay: 14, factor: 0.6 }],
  accountSince: {}, // { "host or *": "YYYY-MM-DD" } for accounts older than the plugin's records
  profilePattern: '^/(in|profile|profiles|user|users|u)/[^/]+', // tested against the URL path
};
const KEEP_DAYS = 30;

const dayKey = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()]
  .map(n => String(n).padStart(2, '0')).join('-');
const dayNumber = key => Date.parse(`${key}T00:00:00Z`) / 86_400_000; // no daylight-saving drift
const minutes = hhmm => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/.exec(hhmm);
  if (!m) throw new Error(`Bad time "${hhmm}", expected HH:MM`);
  return hhmm === '24:00' ? 1440 : Number(m[1]) * 60 + Number(m[2]);
};
const isRange = r => Array.isArray(r) && r.length === 2 && r[0] >= 0 && r[1] >= r[0];
const isCounts = o => Object.values(o).every(n => Number.isInteger(n) && n >= 0);
const isShare = n => typeof n === 'number' && n >= 0 && n <= 1;
const newestDays = object => Object.fromEntries(Object.entries(object).sort().slice(-KEEP_DAYS));

/** Identifies an action for de-duplication without storing what was typed. */
const fingerprint = (...parts) =>
  crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

function readJson(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
  // A damaged file throws on purpose: starting over would reset the caps.
  return JSON.parse(text);
}

// Several sessions may count at once. mkdir is atomic on every platform.
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withLock(lock, work) {
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (const start = Date.now(); ;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if (!['EEXIST', 'EPERM'].includes(e.code)) throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch {}
      if (age > 10_000) fs.rmSync(lock, { recursive: true, force: true }); // left by a crash
      else if (Date.now() - start > 15_000) throw new Error('The action counts are locked by another session');
      else sleepSync(5 + Math.random() * 20);
    }
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function loadConfig(overrides = {}) {
  const config = {
    ...DEFAULTS,
    ...overrides,
    limits: { ...DEFAULTS.limits, ...overrides.limits },
    longBreak: { ...DEFAULTS.longBreak, ...overrides.longBreak },
  };
  if (!isCounts(config.limits) || !Object.values(config.hostLimits).every(isCounts))
    throw new Error('Limits must be whole numbers, 0 or more');
  if (!isRange(config.delaySec) || !isRange(config.longBreak.sec)) throw new Error('Bad delay range');
  if (!(config.dedupeSec >= 0)) throw new Error('dedupeSec must be 0 or more');
  if (minutes(config.workStart) >= minutes(config.workEnd)) throw new Error('workStart must be before workEnd');
  if (!isShare(config.offPeakFactor) ||
    !config.timeOfDay.every(w => isShare(w.factor) && minutes(w.from) < minutes(w.to)) ||
    !config.warmup.every(w => isShare(w.factor) && w.untilDay >= 1))
    throw new Error('Factors must be between 0 and 1, with valid times and days');
  if (!Object.values(config.accountSince).every(d => !Number.isNaN(dayNumber(d))))
    throw new Error('accountSince dates must be YYYY-MM-DD');
  return config;
}

class HumanBehaviorScheduler {
  constructor({ file, config, ignoreHours = false, now = () => new Date(), random = Math.random }) {
    this.file = file;
    this.config = loadConfig(config);
    this.ignoreHours = ignoreHours;
    this.now = now;
    this.random = random;
  }

  static forDataDir(dir, { env = process.env, ignoreHours = false, defaults = {} } = {}) {
    const overrides = readJson(env.AGENTIC_HUMAN_LIMITS || path.join(dir, 'limits.json'), {});
    return new HumanBehaviorScheduler({ file: path.join(dir, 'scheduler.json'), config: { ...defaults, ...overrides }, ignoreHours });
  }

  load() {
    return { counts: {}, hosts: {}, firstSeen: {}, recent: {}, notBefore: null, ...readJson(this.file, {}) };
  }

  isProfile(url) {
    try {
      return new RegExp(this.config.profilePattern, 'i').test(new URL(url).pathname);
    } catch {
      return false;
    }
  }

  withinWorkingHours(at = this.now()) {
    if (this.ignoreHours) return true;
    const minute = at.getHours() * 60 + at.getMinutes();
    return this.config.workDays.includes(at.getDay()) &&
      minute >= minutes(this.config.workStart) && minute < minutes(this.config.workEnd);
  }

  timeFactor(at = this.now()) {
    if (this.ignoreHours) return 1;
    const minute = at.getHours() * 60 + at.getMinutes();
    const window = this.config.timeOfDay.find(w => minute >= minutes(w.from) && minute < minutes(w.to));
    return window ? window.factor : this.config.offPeakFactor;
  }

  warmupFactor(host, state = this.load(), at = this.now()) {
    const today = dayKey(at);
    const since = this.config.accountSince[host] || this.config.accountSince['*'] || state.firstSeen[host] || today;
    const age = dayNumber(today) - dayNumber(since) + 1;
    return this.config.warmup.find(w => age <= w.untilDay)?.factor ?? 1;
  }

  isDuplicate(key, state, at) {
    return !!key && at.getTime() - Date.parse(state.recent[key] || 0) < this.config.dedupeSec * 1000;
  }

  /** May an action of this kind run? waitMs is how long to hold it first. */
  check(category, { host = 'unknown', key } = {}) {
    const at = this.now();
    if (!this.withinWorkingHours(at))
      return { ok: false, reason: `Outside working hours (${this.config.workStart}-${this.config.workEnd}, working days only).` };
    const state = this.load();
    if (this.isDuplicate(key, state, at))
      return { ok: false, reason: `The same action ran less than ${this.config.dedupeSec}s ago. Check whether it worked before repeating it.` };

    const base = this.config.limits[category] ?? this.config.limits.other;
    const hostBase = this.config.hostLimits[host]?.[category] ?? base;
    // A cap above zero never rounds down to nothing.
    const scaled = (cap, factor) => (cap && factor ? Math.max(1, Math.floor(cap * factor)) : 0);
    const time = this.timeFactor(at), warm = this.warmupFactor(host, state, at);
    const today = dayKey(at);
    for (const [where, used, cap] of [
      ['all hosts', state.counts[today]?.[category] || 0, scaled(base, time)],
      [host, state.hosts[today]?.[host]?.[category] || 0, scaled(hostBase, time * warm)],
    ]) {
      if (used >= cap) {
        const why = [time < 1 && `time of day ${time}x`, where === host && warm < 1 && `warm-up ${warm}x`].filter(Boolean);
        return { ok: false, reason: `Daily cap reached for ${category} on ${where}: ${used} of ${cap}${why.length ? ` (${why.join(', ')})` : ''}.` };
      }
    }
    // Bounded, so a clock set backwards cannot block for ever.
    const longest = (this.config.delaySec[1] + this.config.longBreak.sec[1]) * 1000;
    const due = state.notBefore ? Date.parse(state.notBefore) - at.getTime() : 0;
    return { ok: true, waitMs: Math.min(Math.max(due || 0, 0), longest) };
  }

  /** Count an action that ran and draw the gap before the next one. */
  record(category, action) {
    return withLock(`${this.file}.lock`, () => this.recordLocked(category, action));
  }

  recordLocked(category, { host = 'unknown', key } = {}) {
    const at = this.now();
    const state = this.load();
    if (this.isDuplicate(key, state, at)) return; // the same action reported twice
    const today = dayKey(at);
    const bump = counts => (counts[category] = (counts[category] || 0) + 1);
    bump(state.counts[today] ||= {});
    bump((state.hosts[today] ||= {})[host] ||= {});
    state.firstSeen[host] ||= today;
    state.counts = newestDays(state.counts);
    state.hosts = newestDays(state.hosts);
    state.recent = Object.fromEntries(Object.entries(state.recent)
      .filter(([, when]) => at.getTime() - Date.parse(when) < this.config.dedupeSec * 1000));
    if (key) state.recent[key] = at.toISOString();

    const between = ([a, b]) => a + this.random() * (b - a);
    let gap = between(this.config.delaySec);
    if (this.random() < this.config.longBreak.chance) gap += between(this.config.longBreak.sec);
    state.notBefore = new Date(at.getTime() + gap * 1000).toISOString();

    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`; // the hook and the page layer both write
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, this.file);
  }

  status() {
    const at = this.now();
    const state = this.load();
    const today = dayKey(at);
    return {
      date: today,
      withinWorkingHours: this.withinWorkingHours(at),
      timeOfDayFactor: this.timeFactor(at),
      used: state.counts[today] || {},
      usedByHost: state.hosts[today] || {},
      warmupByHost: Object.fromEntries(Object.keys(state.firstSeen).map(h => [h, this.warmupFactor(h, state, at)])),
      limits: this.config.limits,
      nextActionNotBefore: state.notBefore,
    };
  }
}

if (require.main === module) {
  const [dir, ...argv] = process.argv.slice(2);
  if (!dir) {
    process.stderr.write('Usage: node scripts/scheduler.cjs <plugin data dir> [--ignore-hours]\n');
    process.exit(1);
  }
  const { ignoreHours } = loadSettings(process.env, argv);
  process.stdout.write(`${JSON.stringify(HumanBehaviorScheduler.forDataDir(dir, { ignoreHours }).status(), null, 2)}\n`);
}

/** Takes one of today's places in a counter kept in a file, or returns false if all are used. */
function takePlace(file, limit, now = new Date()) {
  return withLock(`${file}.lock`, () => {
    const day = dayKey(now), state = readJson(file, {}), used = state.day === day ? state.used : 0;
    if (!(used < limit)) return false; // also when the count is unreadable
    fs.writeFileSync(file, JSON.stringify({ day, used: used + 1 }));
    return true;
  });
}

module.exports = { takePlace, HumanBehaviorScheduler, DEFAULTS, loadConfig, fingerprint };
