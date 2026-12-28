'use strict';
// Loaded by Playwright MCP through --init-page. Slows clicks and typing, draws a
// visible cursor, keeps the browser on allowed hosts, and refuses risky buttons
// that never went through approval.
//
// The human-like pace exists so a person can follow along and sites are not
// hammered. This is a safety aid, not a security boundary. It does not hide that
// the browser is automated and does not try to pass bot checks.
const fs = require('fs');
const path = require('path');
const { isRisky, isSearch } = require('./risk.cjs');
const { HumanBehaviorScheduler, fingerprint } = require('./scheduler.cjs');
const { loadSettings, isAllowedUrl, refusal } = require('./settings.cjs');
const { TYPING, between, bezierPath, pickPoint, planSlip, scrollPlan } = require('./human-input.cjs');

// Milliseconds. "key" is the range between keystrokes, "punct" the pause after punctuation.
const SPEEDS = {
  calm:   { think: 1200, glide: 900, key: [50, 200], word: 200, punct: [150, 400], after: 800, press: [40, 120], hover: [100, 300], human: true },
  normal: { think: 500,  glide: 450, key: [25, 100], word: 80,  punct: [60, 160],  after: 300, press: [30, 80],  hover: [100, 200], human: true },
  fast:   { think: 100,  glide: 150, key: [5, 15],   word: 0,   punct: [0, 0],     after: 0,   press: [0, 0],    hover: [0, 0],     human: false },
};
const MAX_HOLD_MS = 150_000; // longer waits are refused instead
const MAX_TYPING_MS = 90_000; // long texts speed up to stay near this
const PATCHED = Symbol.for('agentic-human.patched');
const guarded = new WeakSet(); // browser contexts that already filter navigation
const pages = new WeakMap(); // page -> { x, y, paused }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const speed = () => SPEEDS[process.env.AGENTIC_HUMAN_SPEED] || SPEEDS.calm;
const stateOf = page => {
  if (!pages.has(page)) pages.set(page, { x: 40, y: 40, paused: false });
  return pages.get(page);
};

async function moveCursor(page, point, state = stateOf(page)) {
  await page.mouse.move(point.x, point.y);
  await page.evaluate(drawCursor, { ...point, paused: state.paused }).catch(() => {}); // page may be navigating
}

// Waits in slices. In longer waits the cursor drifts a little around its spot.
// Nothing moves while paused: the mouse is the user's then.
async function pace(page, ms) {
  const state = stateOf(page);
  for (let left = ms; left > 0;) {
    const slice = Math.min(left, between(300, 700));
    await sleep(slice);
    left -= slice;
    if (left > 0 && !state.paused && !page.isClosed())
      await moveCursor(page, { x: state.x + between(-2, 2), y: state.y + between(-2, 2) }).catch(() => {});
  }
  while (state.paused && !page.isClosed()) await sleep(200);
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
    href: el.closest('a[href], area[href]')?.href || null,
    search: el.type === 'search' || !!el.closest('[role=search], [role=searchbox]') ||
      [el.name === 'q' ? 'search' : '', el.placeholder, el.getAttribute('aria-label')].join(' '),
    // A slip and Backspace is only safe where nothing completes the text for you.
    plain: !el.closest('[role=combobox]') &&
      !['maxlength', 'list', 'aria-autocomplete'].some(a => el.hasAttribute(a)),
  };
}

// The first line box of the element, relative to its bounding box. A wrapped link
// has gaps inside its bounding box, so a point must come from one of its lines.
function clickArea(el) {
  const box = el.getBoundingClientRect();
  const line = el.getClientRects()[0] || box;
  return {
    left: line.left - box.left, top: line.top - box.top, width: line.width, height: line.height,
    borderLeft: el.clientLeft, borderTop: el.clientTop,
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

const dataDir = () => (process.env.AGENTIC_HUMAN_STATE ? path.dirname(process.env.AGENTIC_HUMAN_STATE) : null);
const hostOf = url => {
  try { return new URL(url).hostname; } catch { return ''; }
};

// The approval hook cannot see the page, so tell it which host is in front.
function notePage(page) {
  const dir = dataDir(), url = page.url?.() || '';
  // Blank and error pages have no site: keep the last real host.
  const host = /^https?:/.test(url) ? hostOf(url) : '';
  if (!dir || !host) return;
  try {
    fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ host }));
  } catch {} // only used to pick per-host caps
}

function requireAllowedPage(locator) {
  const url = locator.page().url?.();
  if (url && !isAllowedUrl(url, loadSettings().hosts)) throw new Error(`Stopped: ${refusal(url)}`);
  notePage(locator.page());
}

// A profile opened through a link counts like one opened by address. The hook
// cannot see where a link goes, so the cap is applied here. Returns the function
// that counts the visit, or null if the link is not a profile.
async function profileVisit(page, href) {
  const dir = dataDir();
  if (!dir || !href) return null;
  const scheduler = HumanBehaviorScheduler.forDataDir(dir, { ignoreHours: loadSettings().ignoreHours });
  if (!scheduler.isProfile(href)) return null;
  const visit = { host: hostOf(href), key: fingerprint('profile_view', href) };
  const slot = scheduler.check('profile_view', visit);
  if (!slot.ok) throw new Error(`Stopped: ${slot.reason} Skip this profile and tell the user.`);
  if (slot.waitMs > MAX_HOLD_MS) throw new Error('Stopped: taking a longer break. Tell the user.');
  await pace(page, slot.waitMs);
  return () => scheduler.record('profile_view', visit);
}

/** Wheel scrolling that starts fast, slows down and sometimes backs up a little. */
async function humanScroll(page, dy) {
  const calm = speed().human;
  for (const step of scrollPlan(dy)) {
    await page.mouse.wheel(0, step.dy);
    await pace(page, calm ? step.wait : 0);
  }
}

// Scrolls with the wheel towards an element outside the window. The exact
// scrollIntoViewIfNeeded afterwards handles inner scroll areas and leftovers.
async function scrollTowards(locator, options) {
  const page = locator.page();
  const view = page.viewportSize?.() ||
    (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null));
  if (!view?.height) return;
  const box = await locator.boundingBox({ timeout: options.timeout });
  if (box && (box.y < 0 || box.y + box.height > view.height))
    await humanScroll(page, box.y + box.height / 2 - view.height / 2);
}

// A short hover with a pixel or two of movement, ending back on the chosen spot.
async function settle(page) {
  const [low, high] = speed().hover;
  if (!high) return;
  const state = stateOf(page);
  const total = between(low, high);
  const nudge = () => (Math.random() < 0.5 ? -1 : 1) * between(1, 2);
  for (const point of [{ x: state.x + nudge(), y: state.y + nudge() }, { x: state.x + nudge(), y: state.y + nudge() }]) {
    await moveCursor(page, point, state);
    await pace(page, total / 2);
  }
  await moveCursor(page, state, state);
}

// Moves to a random spot near the middle of the element, along a curve. Returns
// that spot as a Playwright "position" option, or null if there is no box.
async function glideTo(locator, options) {
  const page = locator.page();
  const s = speed(), state = stateOf(page);
  // A popup can cover the tab being worked in. The user must see it, and Chrome slows hidden tabs.
  await page.bringToFront?.().catch(() => {});
  await scrollTowards(locator, options);
  await locator.scrollIntoViewIfNeeded({ timeout: options.timeout });
  const box = await locator.boundingBox({ timeout: options.timeout });
  if (!box) return null;
  const area = await locator.evaluate(clickArea, undefined, { timeout: options.timeout });
  const line = area?.width > 0 ? area : { left: 0, top: 0, width: box.width, height: box.height, borderLeft: 0, borderTop: 0 };
  const point = pickPoint(line);
  const inBox = { x: line.left + point.x, y: line.top + point.y };
  const steps = Math.max(1, Math.round(s.glide / 30));
  const route = bezierPath(state, { x: box.x + inBox.x, y: box.y + inBox.y }, steps,
    { viewport: page.viewportSize?.(), flourish: s.human });
  for (const { x, y, pause } of route) {
    Object.assign(state, { x, y });
    await moveCursor(page, { x, y }, state);
    await pace(page, s.glide / steps);
    if (pause) await sleep(pause); // hesitation on the way
  }
  await pace(page, s.think * between(0.6, 1.4)); // time to see what is about to happen
  // "position" is measured from inside the border.
  return { x: Math.max(1, inBox.x - line.borderLeft), y: Math.max(1, inBox.y - line.borderTop) };
}

function typingPlan(text, s = speed(), { typos = false, random = Math.random } = {}) {
  const chars = Array.from(text);
  const pauseAfter = c => (/[.,;:!?\n।]/.test(c) ? between(s.punct[0], s.punct[1], random)
    : c === ' ' ? s.word * between(0.5, 1.5, random) : 0);
  const waits = chars.map((c, i) => {
    const slow = i < TYPING.slowStartChars ? TYPING.slowStartFactor : 1; // getting started
    return between(s.key[0], s.key[1], random) * slow + pauseAfter(c);
  });
  const total = waits.reduce((a, b) => a + b, 0);
  const scale = Math.min(1, MAX_TYPING_MS / Math.max(1, total));
  // Very long text goes in small groups, because each call has its own cost.
  const size = Math.max(1, Math.ceil(chars.length / 3000));
  const plan = [];
  for (let i = 0; i < chars.length;) {
    if (chars[i] === '\n') {
      plan.push({ newline: true, wait: waits[i] * scale });
      i++;
      continue;
    }
    // Slips only when the text is short enough not to be rushed.
    const slip = typos && scale === 1 ? planSlip(chars, i, random) : null;
    let group = '', wait = 0;
    while (i < chars.length && chars[i] !== '\n' && Array.from(group).length < size) {
      wait += waits[i] * scale;
      group += chars[i++];
    }
    plan.push({ text: group, wait, ...slip });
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

  const slow = (name, optionsIndex, { guarded: needsCheck = false, aim = true, button = false } = {}) =>
    async function (...args) {
      const options = args[optionsIndex] || {};
      requireAllowedPage(this);
      let countVisit = null;
      if (needsCheck) {
        const { label, href } = await this.evaluate(describe, undefined, { timeout: options.timeout });
        if (isRisky(label)) requireApproval(`the button labelled "${label}"`);
        countVisit = await profileVisit(this.page(), href);
      }
      const position = await glideTo(this, options);
      if (button) await settle(this.page());
      if (aim && position) {
        const [low, high] = speed().press;
        args[optionsIndex] = {
          ...options,
          position: options.position || position,
          ...(button && high && { delay: options.delay ?? between(low, high) }),
        };
      }
      let result;
      try {
        result = await original[name].apply(this, args);
      } finally {
        countVisit?.(); // a failed click may still have opened the profile
      }
      await pace(this.page(), speed().after);
      return result;
    };
  proto.click = slow('click', 0, { guarded: true, button: true });
  proto.dblclick = slow('dblclick', 0, { guarded: true, button: true });
  proto.hover = slow('hover', 0);
  proto.setChecked = slow('setChecked', 1);
  proto.selectOption = slow('selectOption', 1, { aim: false });

  async function typeCalmly(locator, text, options, replace) {
    requireAllowedPage(locator);
    const { tag, type, plain } = await locator.evaluate(describe, undefined, { timeout: options.timeout });
    if (tag === 'input' && type === 'password')
      throw new Error('Stopped: this is a password field. Ask the user to log in by hand in the browser window.');
    await glideTo(locator, options);
    // Dates, sliders and the like cannot be typed letter by letter.
    if (tag === 'input' && !TYPEABLE.has(type))
      return original[replace ? 'fill' : 'type'].call(locator, text, options);
    if (replace) await original.fill.call(locator, '', options);
    // A bare Enter would submit a form or send a chat message without approval.
    const value = tag === 'input' ? text.replace(/\r?\n/g, ' ') : text.replace(/\r\n/g, '\n');
    // Slips only where the whole value can be read back and repaired afterwards.
    const typos = replace && plain && speed().human && process.env.AGENTIC_HUMAN_TYPOS !== 'off' &&
      (tag === 'textarea' || (tag === 'input' && type === 'text'));
    let slipped = false;
    for (const step of typingPlan(value, speed(), { typos })) {
      if (step.newline) await original.press.call(locator, 'Shift+Enter', options);
      else {
        if (step.typo) {
          slipped = true;
          const wrong = [step.typo, step.late].filter(Boolean); // "late": noticed one letter later
          for (const char of wrong) {
            await original.type.call(locator, char, options);
            await pace(locator.page(), between(...speed().key));
          }
          await pace(locator.page(), between(150, 450)); // time to notice
          for (let n = wrong.length; n > 0; n--) {
            await original.press.call(locator, 'Backspace', options);
            await pace(locator.page(), between(...speed().key));
          }
        }
        await original.type.call(locator, step.text, options);
      }
      await pace(locator.page(), step.wait);
    }
    if (slipped && (await locator.inputValue({ timeout: options.timeout })) !== value)
      await original.fill.call(locator, value, options);
  }
  proto.fill = function (text, options = {}) { return typeCalmly(this, text, options, true); };
  proto.type = function (text, options = {}) { return typeCalmly(this, text, options, false); };
  proto.pressSequentially = proto.type;

  proto.press = async function (key, options = {}) {
    requireAllowedPage(this);
    if (/(^|\+)(Numpad)?Enter$/.test(key)) {
      const { search } = await this.evaluate(describe, undefined, { timeout: options.timeout });
      if (search !== true && !isSearch(search)) requireApproval('pressing Enter in this field');
      await pace(this.page(), speed().think);
    }
    return original.press.call(this, key, options);
  };
}

/** Click or type by selector, at the same pace and with the same checks. */
async function humanClick(page, selector, options) {
  const locator = page.locator(selector);
  patch(Object.getPrototypeOf(locator));
  return locator.click(options);
}
async function humanType(page, selector, text, options) {
  const locator = page.locator(selector);
  patch(Object.getPrototypeOf(locator));
  return locator.fill(text, options);
}

/* ---------- allowed hosts ---------- */

// The hook checks addresses the agent asks for. This also covers links, forms,
// popups and redirects followed inside the browser.
async function guardHosts(page) {
  const { hosts } = loadSettings();
  const context = page.context();
  if (!guarded.has(context)) {
    guarded.add(context);
    await context.route(url => !isAllowedUrl(url.href, hosts), route => {
      let mainFrame = true; // a popup's first request has no frame yet
      try {
        mainFrame = !route.request().frame().parentFrame();
      } catch {}
      return route.request().isNavigationRequest() && mainFrame ? route.abort('blockedbyclient') : route.fallback();
    });
  }
  // Redirects are not routed again, so leave a disallowed page as soon as it loads.
  const leave = async url => {
    if (isAllowedUrl(url, hosts)) return notePage(page);
    console.error(`Calm browser: left ${refusal(url)}`);
    // The page being left must not be able to keep the tab with a "Leave site?" box.
    const accept = dialog => (dialog.type() === 'beforeunload' ? dialog.accept().catch(() => {}) : undefined);
    page.on('dialog', accept);
    try {
      await page.goto('about:blank').catch(() => {});
    } finally {
      page.off('dialog', accept);
    }
  };
  page.on('framenavigated', frame => (frame === page.mainFrame() ? leave(frame.url()) : undefined));
  await leave(page.url());
}

async function initPage({ page }) {
  patch(Object.getPrototypeOf(page.locator('html')));
  await guardHosts(page);
  const bringToFront = page.bringToFront.bind(page); // Playwright MCP calls this on tab switch
  page.bringToFront = async () => {
    await bringToFront();
    notePage(page);
  };
  const state = stateOf(page);
  // The binding and key listener are visible to the page. /audit-page reports them.
  await page.exposeBinding('__agenticHumanPause', async () => {
    state.paused = !state.paused;
    await page.evaluate(drawCursor, state).catch(() => {});
  });
  await page.addInitScript(installPauseKey);
  await page.evaluate(installPauseKey).catch(() => {});
  if (/HeadlessChrome/.test(await page.evaluate(() => navigator.userAgent).catch(() => '')))
    console.error('Calm browser: headless mode puts "HeadlessChrome" in the user agent, so sites can see it.');
}

// Playwright MCP reads the "default" export.
module.exports = { default: initPage, patch, guardHosts, humanClick, humanType, humanScroll, typingPlan, SPEEDS, MAX_TYPING_MS };
