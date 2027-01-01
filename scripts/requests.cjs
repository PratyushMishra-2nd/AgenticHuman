'use strict';
// Reads outgoing requests, so the user can approve what is really sent and not
// only the button that sent it. The idea of guarding writes at the network, and
// siteKey, come from turbo-browser-mcp (MIT, https://github.com/Tthanh2k6/turbo-browser-mcp).
const { clean } = require('./risk.cjs');

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const GUARDED = new Set(['document', 'xhr', 'fetch', 'ping']);
const SECRET = /pass(?:word|wd)?|secret|token|csrf|xsrf|nonce|auth|session|api[-_]?key|card|cvv|cvc|iban|otp|captcha|turnstile-response|one[-_]?time|pin$/i;
const MAX_FIELDS = 60, MAX_VALUE = 400;

const TWO_PART = /^(?:co|com|org|net|gov|ac|edu|gob|or|ne)\.[a-z]{2}$/;
function siteKey(host) {
  const h = String(host || '').toLowerCase();
  if (!h || /^[\d.]+$/.test(h) || h.includes(':')) return h;
  const parts = h.split('.');
  const keep = TWO_PART.test(parts.slice(-2).join('.')) ? 3 : 2;
  return parts.slice(-keep).join('.');
}
const hostOf = url => {
  try { return new URL(url).hostname; } catch { return ''; }
};
const sameSite = (a, b) => siteKey(hostOf(a)) === siteKey(hostOf(b));

const isWrite = ({ method, type, navigation }) =>
  WRITES.has(String(method || 'GET').toUpperCase()) && (navigation || GUARDED.has(type));

// A long unbroken run of letters and digits may be a token, but also data a page packed up.
// So it is hidden, and the user is told that something long is there.
const LONG = '••• (200 or more characters in one piece, hidden)';
const mask = (name, value) => {
  const text = String(value).trim();
  if (SECRET.test(name) || /^\d(?:[ -]?\d){12,18}$/.test(text)) return '•••';
  return /^[\w.~+/=-]{200,}$/.test(text) ? LONG : value;
};

function flatten(value, name, out) {
  if (out.length >= MAX_FIELDS) return;
  if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) flatten(v, name ? `${name}.${k}` : k, out);
  else if (value !== null && value !== undefined && value !== '') out.push({ name: name || 'value', value: String(value) });
}

/** { fields, readable, truncated }. "readable: false" is shown to the user, never hidden. */
function parseBody(body, contentType = '') {
  if (!body) return { fields: [], readable: true };
  const text = String(body), fields = [];
  try {
    const boundary = /multipart\/form-data;.*?boundary="?([^";]+)/i.exec(contentType)?.[1];
    if (boundary) {
      for (const part of text.split(`--${boundary}`).slice(1, -1)) {
        const [head, ...rest] = part.replace(/^\r?\n/, '').split(/\r?\n\r?\n/);
        const name = /name="([^"]*)"/i.exec(head)?.[1] || 'part', file = /filename="([^"]*)"/i.exec(head)?.[1];
        fields.push({ name, value: file !== undefined ? `file: ${file}` : rest.join('\n\n').replace(/\r?\n$/, '') });
      }
    } else if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
      flatten(JSON.parse(text), '', fields);
    } else if (/x-www-form-urlencoded/i.test(contentType) || /^[\w.%+[\]-]+=[^\s]*$/.test(text)) {
      for (const [name, value] of new URLSearchParams(text)) if (value) fields.push({ name, value });
    } else if (/^text\/plain/i.test(contentType) && !/[\x00-\x08]/.test(text)) {
      fields.push({ name: 'text', value: text });
    } else return { fields: [], readable: false };
  } catch {
    return { fields: [], readable: false };
  }
  return {
    fields: fields.slice(0, MAX_FIELDS).map(f => ({ name: f.name, value: f.value.slice(0, MAX_VALUE) })),
    readable: true, truncated: fields.length >= MAX_FIELDS || fields.some(f => f.value.length > MAX_VALUE),
  };
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const MONEY = /(?:[$€£₹¥]|\b(?:usd|eur|gbp|inr|rs\.?)\s?)\s?\d[\d,]*(?:\.\d+)?/gi;
const AMOUNT_NAME = /amount|total|price|sum|cost/i;
const digits = s => String(s).replace(/[^\d.]/g, '').replace(/\.0+$/, '');
const looseText = s => clean(s).toLowerCase();

/**
 * Said against did. "said" is everything the user was shown or told: field values
 * and the agent's own words. Returns what the request holds that nobody mentioned.
 */
function surprises(said, request) {
  const known = looseText(said.join('\n')), found = [];
  const knownNumbers = new Set((known.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(digits));
  for (const { name, value } of request.fields) {
    for (const email of value.match(EMAIL) || [])
      if (!known.includes(email.toLowerCase())) found.push({ name, value: email, why: 'recipient or address you were not shown' });
    if (SECRET.test(name)) continue;
    const amounts = AMOUNT_NAME.test(name) && /^\s*[\d.,]+\s*$/.test(value) ? [value] : value.match(MONEY) || [];
    for (const amount of amounts) {
      const n = digits(amount);
      // 49900 may be 499.00 in cents.
      if (n && !knownNumbers.has(n) && !knownNumbers.has(digits(String(Number(n) / 100))))
        found.push({ name, value: amount, why: 'amount you were not shown' });
    }
  }
  if (request.readable === false) found.push({ name: 'body', value: 'cannot be read', why: 'format not understood' });
  return found.filter((f, i) => found.findIndex(g => g.value === f.value) === i);
}

const forDisplay = fields => fields.map(f => ({ ...f, value: mask(f.name, f.value) }));

module.exports = { WRITES, SECRET, isWrite, parseBody, surprises, siteKey, sameSite, hostOf, mask, forDisplay };
