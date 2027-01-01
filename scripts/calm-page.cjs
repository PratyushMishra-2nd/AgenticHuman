'use strict';
// Runs inside Playwright. Every click, key, drag and tick goes through the gate,
// is read from the live page again just before it happens, and is paced so that a
// person can follow. Requests the action causes are held until they match what the
// user saw. Loaded by Playwright MCP (--init-page) and by the library (index.cjs).
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { riskOf, clean, normalizeKey, isSubmitKey } = require('./risk.cjs');
const { isAllowedUrl, refusal } = require('./settings.cjs');
const { Policy, automation, canSolve } = require('./policy.cjs');
const { defaultSolver, limitedView, TOKEN_LIFE_MS, CALLBACK_LABEL } = require('./captcha.cjs');
const { isWrite, parseBody, sameSite, siteKey, hostOf } = require('./requests.cjs');
const { connect } = require('./link.cjs');
const { readFacts, findHiddenOrders, clickArea, draw, installKeys } = require('./in-page.cjs');
const { TYPING, between, bezierPath, pickPoint, planSlip, scrollPlan, seeded, PERSONALITIES, reachFactor } = require('./human-input.cjs');

// Milliseconds. "key" is the range between keystrokes, "punct" the pause after punctuation.
const SPEEDS = {
  calm:    { think: 1200, glide: 900, key: [50, 200], word: 200, punct: [150, 400], after: 800, press: [40, 120], hover: [100, 300], human: true },
  normal:  { think: 500,  glide: 450, key: [25, 100], word: 80,  punct: [60, 160],  after: 300, press: [30, 80],  hover: [100, 200], human: true },
  fast:    { think: 100,  glide: 150, key: [5, 15],   word: 0,   punct: [0, 0],     after: 0,   press: [0, 0],    hover: [0, 0],     human: false },
  instant: { think: 0,    glide: 0,   key: [0, 0],    word: 0,   punct: [0, 0],     after: 0,   press: [0, 0],    hover: [0, 0],     human: false },
};
const MAX_TYPING_MS = 90_000; // long texts speed up to stay near this
const WATCH_MS = 10_000; // requests this long after an action still belong to it
const TYPEABLE = new Set(['text', 'search', 'email', 'url', 'tel']);
const CAPTCHA_PROVIDERS = ['2captcha', 'capsolver', 'anticaptcha'];
const PATCHED = Symbol.for('agentic-human.patched');

const sleep = ms => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : undefined);
const stopped = reason => new Error(`Stopped: ${reason}`);
const REMOTE = ['ready', 'checkUrl', 'checkAction', 'stillSame', 'checkRequest', 'finish', 'setPaused', 'expected', 'unread', 'captchaPlace', 'captchaAttempt'];

class Layer {
  constructor({ gate, policy = new Policy(), env = process.env, solver = defaultSolver }) {
    Object.assign(this, { gate, policy, env, solver, pages: new WeakMap(), contexts: new WeakMap() });
    const { seed } = policy.rules;
    this.random = seed === null ? () => Math.random() : seeded(Number(seed));
    this.held = false; // clutch
    this.typed = []; // the last texts typed, for the WebSocket guard
    this.userControl = false;
    this.binding = `k${crypto.randomBytes(9).toString('hex')}`;
  }

  state(page) {
    if (!this.pages.has(page)) this.pages.set(page, { x: 40, y: 40, paused: false });
    return this.pages.get(page);
  }

  /** Adaptive: calm where something is at stake, quick while looking around. */
  speed(kind) {
    const { pace, personality } = this.policy.rules;
    const wanted = this.env.AGENTIC_HUMAN_SPEED || pace;
    const base = SPEEDS[wanted === 'adaptive' ? (kind ? 'calm' : 'normal') : wanted] || SPEEDS.calm;
    const p = PERSONALITIES[personality];
    return { ...base, think: base.think * p.time, glide: base.glide * p.reach, after: base.after * p.time, key: base.key.map(n => n * p.typing) };
  }

  /* ---------- drawing and pausing ---------- */

  async show(page, what) {
    if (this.policy.rules.overlays.cursor) await page.evaluate(draw, what).catch(() => {}); // the page may be leaving
  }
  async moveCursor(page, point, extra) {
    const state = this.state(page);
    await page.mouse.move(point.x, point.y);
    await this.show(page, { x: point.x, y: point.y, paused: state.paused, ...extra });
  }

  /** Waits in slices, drifting a little. Nothing moves while the user has the page. */
  async pace(page, ms) {
    const state = this.state(page);
    for (let left = ms; left > 0;) {
      const slice = Math.min(left, between(300, 700, this.random));
      await sleep(slice);
      left -= slice;
      if (left > 0 && !state.paused && !this.userControl && !page.isClosed())
        await this.moveCursor(page, { x: state.x + between(-2, 2, this.random), y: state.y + between(-2, 2, this.random) }).catch(() => {});
    }
    await this.free(page);
  }
  async free(page) {
    const state = this.state(page);
    while ((state.paused || this.userControl) && !page.isClosed()) await sleep(200);
    if (state.taken) {
      const { heading, chosen } = state.taken;
      state.taken = null;
      throw stopped(`the user took the mouse on the way to "${heading}"${chosen ? ` and clicked "${chosen}"` : ''}. Take a new snapshot and go on from what they did.`);
    }
    const ready = await this.gate.ready();
    if (!ready.ok) throw stopped(ready.reason);
  }

  /* ---------- hosts and requests ---------- */

  requireAllowed(page) {
    const url = page.url?.();
    if (url && !isAllowedUrl(url, this.policy.hosts)) throw stopped(refusal(url));
  }

  // The gate checks addresses the agent asks for. This also covers links, forms,
  // popups and redirects followed inside the browser.
  async guardHosts(page) {
    const context = page.context();
    if (!this.contexts.has(context)) {
      this.contexts.set(context, { until: 0, holds: new Set(), responses: [], failed: 0 });
      await context.route(url => !isAllowedUrl(url.href, this.policy.hosts), route => {
        const request = route.request();
        let mainFrame = true, origin = ''; // a popup's first request has no frame yet
        try {
          mainFrame = !request.frame().parentFrame();
          origin = request.frame().url();
        } catch {}
        if (request.isNavigationRequest() && mainFrame) return route.abort('blockedbyclient');
        // With access "read" nothing may leave for another site either, not even an image.
        if (this.policy.site(hostOf(origin)).access === 'read' && !sameSite(request.url(), origin)) return route.abort('blockedbyclient');
        return route.fallback();
      });
      await context.route('**/*', route => this.onRequest(context, route));
      if (this.policy.rules.webSockets) await context.routeWebSocket?.(/.*/, socket => this.onSocket(context, socket));
    }
    // Redirects are not routed again, so leave a disallowed page as soon as it loads.
    const leave = async url => {
      if (isAllowedUrl(url, this.policy.hosts)) return;
      console.error(`AgenticHuman: left ${refusal(url)}`);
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

  async onRequest(context, route) {
    const watch = this.contexts.get(context), request = route.request();
    const info = { method: request.method(), type: request.resourceType(), navigation: request.isNavigationRequest() };
    if (!isWrite(info) || this.userControl || (!watch.solving && Date.now() > watch.until)) return route.fallback();
    let page = '';
    try { page = request.frame().url(); } catch {}
    // Statistics and other background traffic to other sites is not held, except in a rehearsal.
    const background = !info.navigation && info.type !== 'document' && page && !sameSite(request.url(), page);
    if (background && !watch.rehearsal) return route.fallback();

    const body = parseBody(request.postData(), request.headers()['content-type'] || '');
    const decide = this.gate.checkRequest({ method: info.method, url: request.url(), page: page || request.url(), ...body })
      .catch(e => ({ ok: false, reason: e.message }));
    watch.holds.add(decide);
    const verdict = await decide;
    watch.until = Date.now() + WATCH_MS; // time spent asking does not count
    if (verdict.ok) {
      if (!verdict.quiet) {
        watch.pending = (watch.pending || 0) + 1;
        const settle = failed => async done => {
          if (done !== request) return;
          context.off?.('requestfinished', ok);
          context.off?.('requestfailed', bad);
          if (failed) watch.failed++;
          else watch.responses.push((await done.response().catch(() => null))?.status() ?? 0);
          watch.pending--;
        };
        const ok = settle(false), bad = settle(true);
        context.on?.('requestfinished', ok);
        context.on?.('requestfailed', bad);
      }
      watch.holds.delete(decide);
      return route.fallback();
    }
    watch.refused = verdict;
    watch.holds.delete(decide);
    // 204 keeps the page, and what is filled in, where it is.
    return info.navigation || info.type === 'document' ? route.fulfill({ status: 204, body: '' }).catch(() => {}) : route.abort('blockedbyclient').catch(() => {});
  }

  /**
   * Chats often send over a socket that is already open. Text the agent typed may only leave
   * that way if the user approved it. Everything else on the socket passes, and binary
   * messages cannot be read.
   */
  onSocket(context, socket) {
    const url = socket.url();
    let page = '';
    try { page = context.pages().map(p => p.url()).find(u => sameSite(url, u)) || ''; } catch {}
    const server = socket.connectToServer();
    let turn = Promise.resolve(); // keeps the messages in order
    socket.onMessage(message => {
      const text = typeof message === 'string' ? clean(message).toLowerCase() : '';
      const typed = this.userControl ? [] : this.typed.filter(t => text.includes(t) || text.includes(JSON.stringify(t).slice(1, -1)));
      turn = turn.then(async () => {
        if (typed.length) {
          const verdict = await this.gate.checkRequest({ method: 'WebSocket', url, page: page || url, readable: true, fields: typed.map(value => ({ name: 'text', value })) })
            .catch(() => ({ ok: false }));
          if (!verdict.ok) return;
        }
        server.send(message);
      });
    });
  }

  /** Runs one input, then waits for the requests it caused and says what became of them. */
  async watched(page, verdict, input) {
    const context = page.context?.(), watch = context && this.contexts.get(context);
    if (!watch) {
      const result = await input();
      await this.gate.finish({ url: page.url?.() });
      return result;
    }
    Object.assign(watch, { until: Date.now() + WATCH_MS, responses: [], failed: 0, refused: null, pending: 0, rehearsal: !!verdict.rehearsal });
    const shots = verdict.approved && this.policy.rules.screenshots ? [await this.shot(page)] : [];
    const result = await input();
    const limit = Date.now() + (verdict.approved || verdict.rehearsal ? 2500 : 250);
    await sleep(120);
    while (watch.holds.size || ((watch.pending || (verdict.approved && !watch.responses.length && !watch.refused)) && Date.now() < limit)) await sleep(50);
    if (watch.refused) throw stopped(watch.refused.reason);
    const expectation = await this.gate.expected?.();
    const expect = expectation ? await this.meets(page, expectation) : null;
    await this.gate.finish({ url: page.url(), statuses: watch.responses.filter(Boolean), failed: watch.failed, expect, evidence: expect ? JSON.stringify(expectation) : '',
      shots: shots.length ? [...shots, await this.shot(page)].filter(Boolean) : [] });
    if (expect === false) throw stopped(`the result is not what you expected (${JSON.stringify(expectation)}). It is now ${page.url()}. Do not repeat the action. Check what happened and tell the user.`);
    return result;
  }
  async shot(page) {
    const file = this.logFile('shots', 'jpg');
    return page.screenshot({ path: file, type: 'jpeg', quality: 60 }).then(() => file, () => null);
  }
  async meets(page, { text, url, gone }) {
    for (const end = Date.now() + 6000; ;) {
      const body = clean(await page.evaluate(() => document.body?.innerText || '').catch(() => '')).toLowerCase();
      if ((!text || body.includes(clean(text).toLowerCase())) && (!gone || !body.includes(clean(gone).toLowerCase())) && (!url || page.url().includes(url))) return true;
      if (Date.now() > end) return false;
      await sleep(200);
    }
  }

  /* ---------- moving ---------- */

  async scroll(page, dy) {
    for (const step of scrollPlan(dy, this.random)) {
      await page.mouse.wheel(0, step.dy);
      await this.pace(page, this.speed().human ? step.wait : 0);
    }
  }
  // Scrolls with the wheel towards an element outside the window. The exact
  // scrollIntoViewIfNeeded afterwards handles inner scroll areas and leftovers.
  async scrollTowards(locator, options) {
    const page = locator.page();
    const view = page.viewportSize?.() || (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null));
    if (!view?.height) return;
    const box = await locator.boundingBox({ timeout: options.timeout });
    if (box && (box.y < 0 || box.y + box.height > view.height)) await this.scroll(page, box.y + box.height / 2 - view.height / 2);
  }

  // A short hover with a pixel or two of movement, ending back on the chosen spot.
  async settle(page, s) {
    const [low, high] = s.hover;
    if (!high) return;
    const state = this.state(page), total = between(low, high, this.random);
    const nudge = () => (this.random() < 0.5 ? -1 : 1) * between(1, 2, this.random);
    const { x, y } = state;
    for (let i = 0; i < 2; i++) {
      await this.moveCursor(page, { x: x + nudge(), y: y + nudge() });
      await this.pace(page, total / 2);
    }
    await this.moveCursor(page, { x, y });
  }

  // Moves to a random spot near the middle of the element, along a curve. Returns
  // that spot as a Playwright "position" option, or null if there is no box.
  async glideTo(locator, options, { kind, label = '' } = {}) {
    const page = locator.page(), s = this.speed(kind), state = this.state(page);
    await this.free(page);
    if (this.policy.rules.focus === 'always') await page.bringToFront?.().catch(() => {});
    await this.scrollTowards(locator, options);
    await locator.scrollIntoViewIfNeeded({ timeout: options.timeout });
    const box = await locator.boundingBox({ timeout: options.timeout });
    if (!box) return null;
    const area = await locator.evaluate(clickArea, undefined, { timeout: options.timeout });
    const line = area?.width > 0 ? area : { left: 0, top: 0, width: box.width, height: box.height, borderLeft: 0, borderTop: 0 };
    const point = pickPoint(line, this.random);
    const inBox = { x: line.left + point.x, y: line.top + point.y };
    const to = { x: box.x + inBox.x, y: box.y + inBox.y };
    const time = s.glide * reachFactor(Math.hypot(to.x - state.x, to.y - state.y), Math.min(line.width, line.height));
    const steps = Math.max(1, Math.round(time / 30));
    state.heading = label;
    state.glideStart = Date.now();
    try {
      for (const { x, y, pause } of bezierPath(state, to, steps, { viewport: page.viewportSize?.(), flourish: s.human, random: this.random })) {
        Object.assign(state, { x, y });
        await this.moveCursor(page, { x, y });
        await this.pace(page, time / steps);
        if (pause) await sleep(pause); // hesitation on the way
      }
      // Never less time before something risky than the user usually needs to hit pause.
      const think = s.think * between(0.6, 1.4, this.random);
      await this.pace(page, kind ? Math.max(think, s.think && (this.reaction || this.policy.rules.reactionMs) * 1.3) : think);
    } finally {
      state.heading = null;
    }
    // "position" is measured from inside the border.
    return { x: Math.max(1, inBox.x - line.borderLeft), y: Math.max(1, inBox.y - line.borderTop) };
  }

  /* ---------- acting ---------- */

  async facts(locator, action, options, extra = {}) {
    const facts = await locator.evaluate(readFacts, { action, key: extra.key }, { timeout: options.timeout });
    return { ...facts, ...extra };
  }

  /** Asks the gate. Returns its verdict, or throws with a reason the agent can act on. */
  async approve(page, facts) {
    const { overlays } = this.policy.rules;
    if (riskOf(facts.visible) || riskOf(facts.name) || facts.submits)
      facts.flinch = await page.evaluate(findHiddenOrders).then(f => (Array.isArray(f) ? f : []), () => []);
    if (facts.flinch?.length && overlays.flinch) await this.show(page, { ...this.state(page), mood: 'flinch' });
    else if (facts.twins?.length && overlays.ghosts) await this.show(page, { ...this.state(page), mood: 'asking', ghosts: [facts.at, ...facts.twins] });
    let fog = [];
    if (overlays.fog && facts.headings?.length && (riskOf(facts.visible) || riskOf(facts.name) || facts.submits))
      fog = (await this.gate.unread?.(facts.headings)) || [];
    if (fog.length) await this.show(page, { fog });
    try {
      const verdict = await this.gate.checkAction(facts);
      if (!verdict.ok) throw stopped(verdict.reason);
      return verdict;
    } finally {
      if (facts.twins?.length || fog.length) await this.show(page, { ghosts: [], fog: [] });
    }
  }

  async clutch(page) {
    await page.bringToFront?.().catch(() => {});
    if (!this.held) await this.show(page, { badge: 'Hold F8 to let the agent go on' });
    while (!this.held && !page.isClosed()) await sleep(50);
    await this.show(page, { badge: '' });
  }

  /** The way every pointer action goes: read, ask, move, read again, act. */
  async act(locator, { action, options = {}, extra, input, button = false }) {
    const page = locator.page();
    this.requireAllowed(page);
    await this.free(page);
    const facts = await this.facts(locator, action, options, extra);
    if (action === 'click' && facts.href && /^https?:/.test(facts.href)) await this.visit(facts.href);
    const verdict = await this.approve(page, facts);
    const s = this.speed(verdict.kind);
    const position = await this.glideTo(locator, options, { kind: verdict.kind, label: clean(facts.visible) || clean(facts.name) });
    if (button) await this.settle(page, s);
    if (verdict.clutch) await this.clutch(page);
    const same = await this.gate.stillSame(await this.facts(locator, action, options, extra));
    if (!same.ok) throw stopped(same.reason);
    const result = await this.watched(page, verdict, () => input(position, s));
    await this.pace(page, s.after);
    return result;
  }

  /**
   * Automation mode: has the CAPTCHA on this page solved, without telling the page. If the page
   * wants to be told through a callback, the user is asked first, because that can submit the form.
   * The token stays in here. Returns { ok, callback } or { ok: false, reason, refused }.
   */
  async solveCaptcha(page) {
    const settings = automation(this.policy.rules, this.policy.env);
    if (!page || !canSolve(settings)) return { ok: false, reason: 'not-configured' };
    const watch = this.contexts.get(page.context?.());
    const refused = e => ({ ok: false, refused: true, reason: String(e.message).replace(/^Stopped: /, '') });
    try {
      this.requireAllowed(page);
      await this.free(page);
    } catch (e) { return refused(e); }
    if (this.policy.site(hostOf(page.url())).access === 'read') return { ok: false, reason: 'read-only-site' };
    const seen = limitedView(page, url => isAllowedUrl(url, this.policy.hosts));
    if (watch) watch.solving = true; // filling in the token can wake the page's own scripts, so hold what they send
    try {
      const found = await this.solver.detectCaptcha(seen);
      if (!found.type) return { ok: false, reason: 'not-found' };
      if (found.unsupported) return { ok: false, reason: 'unsupported-variant' };
      // Counted here, just before it costs money: the agent can ask for this as often as it likes.
      if (!(await this.gate.captchaPlace())) return { ok: false, reason: 'daily-limit' };
      const where = page.url();
      const solved = await this.attempt(seen, found, settings);
      if (!solved.ok) return solved;
      try { await this.free(page); } catch (e) { return refused(e); } // paused or stopped meanwhile
      const pending = { type: solved.type, token: solved.token, callbackName: found.callbackName, siteKey: found.siteKey, at: Date.now() };
      if (!(await this.solver.hasCallback(seen))) return { ok: true, callback: false };

      const look = async () => {
        const facts = await this.solver.callbackFacts(seen);
        return { ...facts, action: 'captcha', visible: facts.tag === 'button' && facts.visible || CALLBACK_LABEL, name: '', submits: false, twins: [] };
      };
      const facts = await look();
      let verdict;
      try {
        verdict = await this.approve(page, facts);
        await this.free(page);
        if (verdict.clutch) await this.clutch(page);
      } catch (e) { return refused(e); }
      if (page.url() !== where) return { ok: false, reason: 'page-changed' };
      if (Date.now() - pending.at > TOKEN_LIFE_MS) return { ok: false, reason: 'token-expired' };
      const same = await this.gate.stillSame(await look());
      if (!same.ok) return { ok: false, reason: 'page-changed' };
      let fired = false;
      try {
        await this.watched(page, verdict, async () => { fired = await this.solver.fireCallback(seen, pending); });
      } catch (e) { return refused(e); }
      return fired ? { ok: true, callback: true } : { ok: false, reason: 'page-changed' };
    } catch {
      return { ok: false, reason: 'page-error' }; // the message could quote the page, so it is left out
    } finally {
      if (watch) Object.assign(watch, { solving: false, until: Date.now() + WATCH_MS });
    }
  }
  /** One paid attempt, and its line in the log. */
  async attempt(page, found, { provider, apiKey }) {
    const solved = await this.solver.solveCaptcha({ page, provider, apiKey, triggerCallback: false, logger: () => {} })
      .catch(() => ({ ok: false, reason: 'page-error' }));
    // Codes only. Anything longer could be text from the provider or the page.
    const reason = solved.ok ? undefined : /^[\w-]{1,60}$/.test(solved.reason) && solved.reason !== apiKey ? solved.reason : 'provider-error';
    await this.gate.captchaAttempt({ timestamp: new Date().toISOString(), type: found.type, provider: CAPTCHA_PROVIDERS.includes(provider) ? provider : 'unknown',
      result: solved.ok ? 'solved' : 'failed', reason });
    return solved.ok ? solved : { ok: false, reason };
  }

  // Links to other hosts are stopped by the route. This counts profile pages.
  async visit(href) {
    if (!isAllowedUrl(href, this.policy.hosts)) return;
    const open = await this.gate.checkUrl(href);
    if (!open.ok) throw stopped(open.reason);
    await sleep(open.waitMs);
  }

  /** A key that can submit or press something, aimed at whatever has the focus. */
  async key(page, locator, key, options, input) {
    this.requireAllowed(page);
    await this.free(page);
    const last = normalizeKey(key).split('+').pop();
    if (/^F[89]$/i.test(last)) throw stopped('F8 and F9 belong to the user.');
    if (!/^(?:Enter|Space|Delete|Backspace)$/.test(last)) return input();
    const facts = await this.facts(locator, 'press', options, { key: normalizeKey(key) });
    // Space and Delete are ordinary typing inside a field. Shift+Enter is a line break there.
    if (facts.editable && (last !== 'Enter' || /(?:^|\+)Shift\+/.test(normalizeKey(key)))) return input();
    if (!isSubmitKey(key) && last !== 'Space') { facts.name = 'Delete'; }
    // On a button or link, Enter and Space are a click.
    if (!facts.editable) facts.submits = facts.submits && facts.tag !== 'a';
    const verdict = await this.approve(page, facts);
    const s = this.speed(verdict.kind);
    await this.pace(page, s.think);
    if (verdict.clutch) await this.clutch(page);
    const again = await this.facts(locator, 'press', options, { key: facts.key });
    if (facts.name === 'Delete') again.name = 'Delete';
    if (!facts.editable) again.submits = facts.submits;
    const same = await this.gate.stillSame(again);
    if (!same.ok) throw stopped(same.reason);
    return this.watched(page, verdict, input);
  }

  async type(locator, text, options, replace, original) {
    const page = locator.page();
    this.requireAllowed(page);
    const { tag, type, plain } = await this.facts(locator, 'type', options);
    if (tag === 'input' && type === 'password')
      throw stopped('this is a password field. Ask the user to log in by hand in the browser window.');
    await this.glideTo(locator, options);
    // Dates, sliders and the like cannot be typed letter by letter.
    if (tag === 'input' && !TYPEABLE.has(type)) return original[replace ? 'fill' : 'type'].call(locator, text, options);
    if (replace) await original.fill.call(locator, '', options);
    // A bare Enter would submit a form or send a chat message without approval.
    const value = tag === 'input' ? text.replace(/\r\n?|\n/g, ' ') : text.replace(/\r\n?/g, '\n');
    if (clean(value).length > 2) this.typed = [...this.typed, clean(value).toLowerCase()].slice(-20);
    const s = this.speed();
    if (s === SPEEDS.instant || !s.key[1]) {
      if (replace && !value.includes('\n')) return original.fill.call(locator, value, options);
    }
    // Slips only where the whole value can be read back and repaired afterwards.
    const wanted = this.env.AGENTIC_HUMAN_TYPOS ? this.env.AGENTIC_HUMAN_TYPOS !== 'off' : this.policy.rules.typos;
    const typos = replace && plain && s.human && wanted && (tag === 'textarea' || (tag === 'input' && type === 'text'));
    let slipped = false;
    for (const step of typingPlan(value, s, { typos, random: this.random })) {
      if (step.newline) await original.press.call(locator, 'Shift+Enter', options);
      else {
        if (step.typo) {
          slipped = true;
          const wrong = [step.typo, step.late].filter(Boolean); // "late": noticed one letter later
          for (const char of wrong) {
            await original.type.call(locator, char, options);
            await this.pace(page, between(...s.key, this.random));
          }
          await this.pace(page, between(150, 450, this.random)); // time to notice
          for (let n = wrong.length; n > 0; n--) {
            await original.press.call(locator, 'Backspace', options);
            await this.pace(page, between(...s.key, this.random));
          }
        }
        await original.type.call(locator, step.text, options);
      }
      await this.pace(page, step.wait);
    }
    if (slipped && (await locator.inputValue({ timeout: options.timeout })) !== value) await original.fill.call(locator, value, options);
  }

  /* ---------- one page ---------- */

  async attach(page) {
    if (this.pages.get(page)?.attached) return;
    const state = this.state(page);
    state.attached = true;
    patchPage(page, this);
    await this.guardHosts(page);
    const bringToFront = page.bringToFront.bind(page); // Playwright MCP calls this on tab switch
    page.bringToFront = async () => (this.policy.rules.focus === 'never' ? undefined : bringToFront());
    await page.exposeBinding(this.binding, (_, what, x, y, chosen) => this.onKey(page, what, x, y, chosen));
    await page.addInitScript(installKeys, this.binding);
    await page.evaluate(installKeys, this.binding).catch(() => {});
    if (this.policy.rules.video) await page.screencast?.start({ path: this.logFile('video', 'webm') }).catch(e => console.error(`AgenticHuman: no video: ${e.message}`));
  }
  logFile(folder, extension) {
    return path.join(this.env.AGENTIC_HUMAN_HOME || path.join(os.homedir(), '.agentic-human'), 'log', folder, `${Date.now()}-${crypto.randomBytes(2).toString('hex')}.${extension}`);
  }
  async onKey(page, what, x, y, chosen) {
    const state = this.state(page);
    if (what === 'pause') {
      state.paused = !state.paused;
      if (state.paused && state.heading !== null && state.heading !== undefined) this.learn(Date.now() - state.glideStart);
      await this.show(page, { x: state.x, y: state.y, paused: state.paused, badge: state.paused ? 'Paused. F9 to go on' : '' });
    } else if (what === 'hold' || what === 'release') this.held = what === 'hold';
    else if (what === 'press' && state.heading && Math.hypot(x - state.x, y - state.y) > 12) state.taken = { heading: state.heading, chosen };
  }
  learn(ms) {
    if (ms > 150 && ms < 5000) this.reaction = this.reaction ? this.reaction * 0.7 + ms * 0.3 : ms;
  }
  /** Hands the page to the user. Nothing is read or clicked until they give it back. */
  async setUserControl(page, on, message = '') {
    this.userControl = on;
    if (!page) return;
    if (on && this.policy.rules.focus !== 'never') await page.bringToFront?.().catch(() => {});
    await this.show(page, { badge: on ? `Your turn: ${message}` : '' });
  }
}

/* ---------- typing plan ---------- */

function typingPlan(text, s = SPEEDS.calm, { typos = false, random = Math.random } = {}) {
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

/* ---------- connecting it to Playwright ---------- */

const layers = new WeakMap(); // browser context -> layer, for the library
let shared = null; // the MCP server has one
const layerOf = page => {
  const layer = layers.get(page.context?.()) || shared;
  if (!layer) throw stopped('the approval service is not connected. Start the browser with "agentic-human mcp".');
  return layer;
};
const useLayer = (layer, context) => (context ? layers.set(context, layer) : (shared = layer));

function patch(proto) {
  if (proto[PATCHED]) return;
  Object.defineProperty(proto, PATCHED, { value: true });
  const original = {};
  for (const name of ['click', 'dblclick', 'tap', 'hover', 'setChecked', 'selectOption', 'fill', 'type', 'press', 'dragTo'])
    if (proto[name]) original[name] = proto[name];
  // A page this project does not manage keeps Playwright's own behaviour.
  const managed = (name, run) => {
    if (!original[name]) return;
    proto[name] = function (...args) {
      return shared || layers.has(this.page().context?.()) || process.env.AGENTIC_HUMAN_GATE ? run.call(this, layerOf(this.page()), ...args) : original[name].apply(this, args);
    };
  };
  const pointer = (name, action, index, { button = false, aim = true } = {}) => managed(name, function (layer, ...args) {
    const options = args[index] || {};
    return layer.act(this, { action, options, button, input: (position, s) => {
      if (aim && position) {
        args[index] = { ...options, position: options.position || position,
          ...(button && s.press[1] && { delay: options.delay ?? between(...s.press, layer.random) }) };
      }
      return original[name].apply(this, args);
    } });
  });
  pointer('click', 'click', 0, { button: true });
  pointer('dblclick', 'click', 0, { button: true });
  pointer('tap', 'click', 0);
  pointer('setChecked', 'check', 1);
  if (original.setChecked) {
    proto.check = function (options) { return this.setChecked(true, options); };
    proto.uncheck = function (options) { return this.setChecked(false, options); };
  }
  managed('hover', async function (layer, options = {}) {
    layer.requireAllowed(this.page());
    const position = await layer.glideTo(this, options);
    const result = await original.hover.call(this, { ...options, ...(position && { position: options.position || position }) });
    await layer.pace(this.page(), layer.speed().after);
    return result;
  });
  managed('selectOption', async function (layer, values, options = {}) {
    layer.requireAllowed(this.page());
    await layer.glideTo(this, options);
    const result = await original.selectOption.call(this, values, options);
    await layer.pace(this.page(), layer.speed().after);
    return result;
  });
  managed('dragTo', async function (layer, target, options = {}) {
    const end = await layer.facts(target, 'drag', options);
    return layer.act(this, { action: 'drag', options, extra: { target: clean(end.visible) || clean(end.name) || clean(end.near) },
      input: () => original.dragTo.call(this, target, options) });
  });
  managed('fill', function (layer, text, options = {}) { return layer.type(this, text, options, true, original); });
  managed('type', function (layer, text, options = {}) { return layer.type(this, text, options, false, original); });
  proto.pressSequentially = proto.type;
  managed('press', function (layer, key, options = {}) {
    return layer.key(this.page(), this, key, options, () => original.press.call(this, normalizeKey(key), options));
  });
}

/** The keyboard, and the shortcuts on the page itself that skip locators. */
function patchPage(page, layer) {
  // The focus may be inside a frame, where the outer page only sees the frame itself.
  const focus = async () => {
    for (const frame of page.frames?.().slice().reverse() || []) {
      const found = frame.locator(':focus:not(iframe):not(frame)');
      if (await found.count().catch(() => 0)) return found.first();
    }
    return page.locator('body');
  };
  const { keyboard } = page;
  if (keyboard) {
    const press = keyboard.press.bind(keyboard), type = keyboard.type.bind(keyboard), down = keyboard.down.bind(keyboard);
    keyboard.press = async (key, options = {}) => layer.key(page, await focus(), key, {}, () => press(normalizeKey(key), options));
    keyboard.down = async key => layer.key(page, await focus(), key, {}, () => down(normalizeKey(key)));
    // Playwright types a line break as Enter.
    keyboard.type = async (text, options) => {
      for (const [i, line] of String(text).split(/\r\n?|\n/).entries()) {
        if (i) await keyboard.press('Shift+Enter');
        if (line) await type(line, options);
      }
    };
  }
  for (const name of ['click', 'dblclick', 'tap', 'hover', 'fill', 'type', 'press', 'check', 'uncheck', 'setChecked', 'selectOption'])
    if (page[name]) page[name] = (selector, ...args) => page.locator(selector)[name](...args);
  if (page.dragAndDrop) page.dragAndDrop = (from, to, options) => page.locator(from).dragTo(page.locator(to), options);
}

/** Entry point for Playwright MCP. The proxy passes the address of its gate. */
let connecting = null;
async function initPage({ page }) {
  patch(Object.getPrototypeOf(page.locator('html')));
  connecting ||= (async () => {
    if (shared) return;
    const address = process.env.AGENTIC_HUMAN_GATE;
    if (!address) throw new Error('Start this browser with "agentic-human mcp": it needs the approval service.');
    let layer = null;
    const current = {};
    const peer = await connect(address, {
      userControl: ({ on, message }) => layer.setUserControl(current.page, on, message),
      ink: ({ source }) => layer.show(current.page, { ink: { source } }),
      reaction: ms => { layer.reaction = ms; },
      url: () => current.page?.url() || '',
      solveCaptcha: () => layer.solveCaptcha(current.page),
    });
    delete process.env.AGENTIC_HUMAN_GATE;
    const gate = Object.fromEntries(REMOTE.map(name => [name, (...args) => peer.call(name, args)]));
    layer = new Layer({ gate });
    layer.current = current;
    useLayer(layer);
  })();
  await connecting;
  // In the user's own browser a tab on another site is left alone: not read, not closed.
  if (process.env.AGENTIC_HUMAN_OWN_BROWSER) shared.requireAllowed(page);
  shared.current.page = page;
  const front = page.bringToFront.bind(page);
  page.bringToFront = async () => { shared.current.page = page; return front(); };
  await shared.attach(page);
  if (/HeadlessChrome/.test(await page.evaluate(() => navigator.userAgent).catch(() => '')))
    console.error('AgenticHuman: headless mode puts "HeadlessChrome" in the user agent, so sites can see it.');
}

// Playwright MCP reads the "default" export.
module.exports = { default: initPage, Layer, patch, patchPage, useLayer, layerOf, typingPlan, SPEEDS, MAX_TYPING_MS, siteKey };
