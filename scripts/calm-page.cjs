'use strict';
// Loaded by Playwright MCP through --init-page. Slows clicks and typing, draws a
// visible cursor, and refuses risky buttons that never went through approval.
//
// The pace is steady and exists so a person can follow along. It is not meant to
// imitate human input or to get past bot detection.
const fs = require('fs');
const { isRisky, isSearch } = require('./risk.cjs');

const SPEEDS = {
  calm:   { think: 1200, glide: 900, key: 90, sentence: 700, after: 800 },
  normal: { think: 500,  glide: 450, key: 45, sentence: 300, after: 300 },
  fast:   { think: 100,  glide: 150, key: 10, sentence: 0,   after: 0 },
};
const MAX_TYPING_MS = 90_000; // long texts speed up to stay near this
const PATCHED = Symbol.for('agentic-human.patched');
const pages = new WeakMap(); // page -> { x, y, paused }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const speed = () => SPEEDS[process.env.AGENTIC_HUMAN_SPEED] || SPEEDS.calm;
const stateOf = page => {
  if (!pages.has(page)) pages.set(page, { x: 40, y: 40, paused: false });
  return pages.get(page);
};

async function pace(page, ms) {
  await sleep(ms);
  while (stateOf(page).paused && !page.isClosed()) await sleep(200);
}

/* ---------- runs inside the page ---------- */

function drawCursor({ x, y, paused }) {
  const id = '__agentic_human_cursor';
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
      position: 'fixed', left: '0', top: '0', width: '22px', height: '22px',
      margin: '-11px 0 0 -11px', borderRadius: '50%', border: '2px solid white',
      boxShadow: '0 0 0 1px rgba(0,0,0,.5)', pointerEvents: 'none', zIndex: '2147483647',
    });
    document.documentElement.appendChild(el);
  }
  el.style.background = paused ? 'rgba(230,120,0,.85)' : 'rgba(30,110,240,.55)';
  el.style.transform = `translate(${x}px, ${y}px)`;
}

function installPauseKey() {
  if (window.__agenticHumanKey) return;
  window.__agenticHumanKey = true;
  window.addEventListener('keydown', e => {
    if (e.key !== 'F9' || !e.isTrusted) return;
    e.preventDefault();
    window.__agenticHumanPause();
  }, true);
}

function describe(el) {
  const node = el.closest('button, a, summary, [role=button], [role=menuitem], input') || el;
  const label = node.getAttribute('aria-label') || node.innerText ||
    (/^(submit|button|image|reset)$/.test(node.type) && (node.value || node.alt)) || node.title || '';
  return {
    tag: el.tagName.toLowerCase(),
    type: (el.getAttribute('type') || 'text').toLowerCase(),
    label: label.trim().replace(/\s+/g, ' ').slice(0, 80),
    search: el.type === 'search' || !!el.closest('[role=search], [role=searchbox]') ||
      [el.name === 'q' ? 'search' : '', el.placeholder, el.getAttribute('aria-label')].join(' '),
  };
}

/* ---------- approval cross-check ---------- */

function wasAsked() {
  if (process.env.AGENTIC_HUMAN_GUARD === 'off') return true;
  try {
    return JSON.parse(fs.readFileSync(process.env.AGENTIC_HUMAN_STATE, 'utf8')).asked === true;
  } catch {
    return false; // no record means no approval
  }
}

function requireApproval(what) {
  if (wasAsked()) return;
  throw new Error(`Stopped: ${what} needs the user's approval. ` +
    'Call the tool again with "element" set to the exact label so the user is asked.');
}

/* ---------- pace ---------- */

async function glideTo(locator, options) {
  const page = locator.page();
  const s = speed(), state = stateOf(page);
  await locator.scrollIntoViewIfNeeded({ timeout: options.timeout });
  const box = await locator.boundingBox({ timeout: options.timeout });
  if (!box) return;
  const from = { x: state.x, y: state.y };
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const steps = Math.max(1, Math.round(s.glide / 30));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, ease = t * t * (3 - 2 * t);
    state.x = from.x + (to.x - from.x) * ease;
    state.y = from.y + (to.y - from.y) * ease;
    await page.mouse.move(state.x, state.y);
    await page.evaluate(drawCursor, state).catch(() => {}); // page may be navigating
    await pace(page, s.glide / steps);
  }
  await pace(page, s.think);
}

function typingPlan(text, s = speed()) {
  const chars = Array.from(text);
  const pauseAfter = c => (/[.!?\n।]/.test(c) ? s.sentence : 0);
  const total = chars.reduce((ms, c) => ms + s.key + pauseAfter(c), 0);
  const scale = Math.min(1, MAX_TYPING_MS / Math.max(1, total));
  // Very long text goes in small groups, because each call has its own cost.
  const size = Math.max(1, Math.ceil(chars.length / 3000));
  const plan = [];
  for (let i = 0; i < chars.length;) {
    if (chars[i] === '\n') {
      plan.push({ newline: true, wait: (s.key + s.sentence) * scale });
      i++;
      continue;
    }
    let group = '', wait = 0;
    while (i < chars.length && chars[i] !== '\n' && Array.from(group).length < size) {
      wait += (s.key + pauseAfter(chars[i])) * scale;
      group += chars[i++];
    }
    plan.push({ text: group, wait });
  }
  return plan;
}

const TYPEABLE = new Set(['text', 'search', 'email', 'url', 'tel']);

function patch(proto) {
  if (proto[PATCHED]) return;
  proto[PATCHED] = true;
  const original = {};
  for (const name of ['click', 'dblclick', 'hover', 'setChecked', 'selectOption', 'fill', 'type', 'press'])
    original[name] = proto[name];

  const slow = (name, optionsIndex, guarded) => async function (...args) {
    const options = args[optionsIndex] || {};
    if (guarded) {
      const { label } = await this.evaluate(describe, undefined, { timeout: options.timeout });
      if (isRisky(label)) requireApproval(`the button labelled "${label}"`);
    }
    await glideTo(this, options);
    const result = await original[name].apply(this, args);
    await pace(this.page(), speed().after);
    return result;
  };
  proto.click = slow('click', 0, true);
  proto.dblclick = slow('dblclick', 0, true);
  proto.hover = slow('hover', 0, false);
  proto.setChecked = slow('setChecked', 1, false);
  proto.selectOption = slow('selectOption', 1, false);

  async function typeCalmly(locator, text, options, replace) {
    const { tag, type } = await locator.evaluate(describe, undefined, { timeout: options.timeout });
    if (tag === 'input' && type === 'password')
      throw new Error('Stopped: this is a password field. Ask the user to log in by hand in the browser window.');
    await glideTo(locator, options);
    // Dates, sliders and the like cannot be typed letter by letter.
    if (tag === 'input' && !TYPEABLE.has(type))
      return original[replace ? 'fill' : 'type'].call(locator, text, options);
    if (replace) await original.fill.call(locator, '', options);
    // A bare Enter would submit a form or send a chat message without approval.
    const value = tag === 'input' ? text.replace(/\r?\n/g, ' ') : text.replace(/\r\n/g, '\n');
    for (const step of typingPlan(value)) {
      if (step.newline) await original.press.call(locator, 'Shift+Enter', options);
      else await original.type.call(locator, step.text, options);
      await pace(locator.page(), step.wait);
    }
  }
  proto.fill = function (text, options = {}) { return typeCalmly(this, text, options, true); };
  proto.type = function (text, options = {}) { return typeCalmly(this, text, options, false); };
  proto.pressSequentially = proto.type;

  proto.press = async function (key, options = {}) {
    if (/(^|\+)(Numpad)?Enter$/.test(key)) {
      const { search } = await this.evaluate(describe, undefined, { timeout: options.timeout });
      if (search !== true && !isSearch(search)) requireApproval('pressing Enter in this field');
      await pace(this.page(), speed().think);
    }
    return original.press.call(this, key, options);
  };
}

async function initPage({ page }) {
  patch(Object.getPrototypeOf(page.locator('html')));
  const state = stateOf(page);
  await page.exposeBinding('__agenticHumanPause', async () => {
    state.paused = !state.paused;
    await page.evaluate(drawCursor, state).catch(() => {});
  });
  await page.addInitScript(installPauseKey);
  await page.evaluate(installPauseKey).catch(() => {});
}

// Playwright MCP reads the "default" export.
module.exports = { default: initPage, patch, typingPlan, SPEEDS, MAX_TYPING_MS };
