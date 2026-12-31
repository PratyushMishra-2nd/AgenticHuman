'use strict';
// What the agent did, one JSON line per event, each line chained to the one
// before. Editing or cutting out a line breaks the chain. Someone who can rewrite the
// whole file can rebuild it, unless a head hash was kept elsewhere: "head()".
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { mask } = require('./requests.cjs');

const hash = (prev, body) => crypto.createHash('sha256').update(prev).update(body).digest('hex');

/** Hides secrets anywhere in an event before it reaches the disk. */
function redact(value, name = '') {
  if (Array.isArray(value)) return value.map(v => redact(v, name));
  if (value && typeof value === 'object') {
    if ('name' in value && 'value' in value) return { ...value, value: mask(value.name, value.value) };
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  return typeof value === 'string' ? mask(name, value) : value;
}

class Journal {
  constructor({ dir, enabled = true, now = () => new Date() }) {
    this.now = now;
    this.enabled = enabled;
    this.session = `${now().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
    this.file = path.join(dir, 'log', `${this.session}.jsonl`);
    this.ledger = path.join(dir, 'sent.jsonl');
    this.prev = '';
    this.events = [];
  }

  write(type, data = {}) {
    const event = { n: this.events.length, at: this.now().toISOString(), type, ...redact(data) };
    this.events.push(event);
    if (!this.enabled) return event;
    const body = JSON.stringify(event);
    this.prev = hash(this.prev, body);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, `${JSON.stringify({ event, hash: this.prev })}\n`, { mode: 0o600 });
    return event;
  }

  head() { return { events: this.events.length, hash: this.prev }; }

  /** The last time this exact thing was sent, or null. Survives restarts. */
  sentBefore(key, withinMs) {
    let lines = [];
    try { lines = fs.readFileSync(this.ledger, 'utf8').trim().split('\n'); } catch {}
    for (const line of lines.reverse()) {
      try {
        const entry = JSON.parse(line);
        if (entry.key === key && this.now() - Date.parse(entry.at) < withinMs) return entry;
      } catch {}
    }
    return null;
  }

  markSent(key, outcome) {
    fs.mkdirSync(path.dirname(this.ledger), { recursive: true });
    fs.appendFileSync(this.ledger, `${JSON.stringify({ key, outcome, at: this.now().toISOString() })}\n`, { mode: 0o600 });
  }
}

function readLog(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/** Recomputes the chain. { ok, events, brokenAt, head } */
function verifyLog(file, expectedHead) {
  let prev = '', n = 0;
  for (const { event, hash: stored } of readLog(file)) {
    prev = hash(prev, JSON.stringify(event));
    if (prev !== stored || event.n !== n) return { ok: false, brokenAt: n };
    n++;
  }
  return { ok: !expectedHead || expectedHead === prev, events: n, head: prev };
}

module.exports = { Journal, readLog, verifyLog, redact };
