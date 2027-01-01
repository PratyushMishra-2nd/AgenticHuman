'use strict';
// One place that decides. The MCP proxy, the page layer and the library all ask
// here, so every client gets the same rules. An approval covers one action with
// exactly the facts the user saw, once. Nobody to ask means no.
const path = require('path');
const { spawn } = require('child_process');
const { riskOf, isVague, isSearch, clean, sameLabel, normalizeKey, isSubmitKey } = require('./risk.cjs');
const { HumanBehaviorScheduler, fingerprint, takePlace } = require('./scheduler.cjs');
const { isAllowedUrl, refusal } = require('./settings.cjs');
const { auditSource, selfTestSource } = require('./audit.cjs');
const { surprises, forDisplay, sameSite, hostOf, SECRET } = require('./requests.cjs');
const { Policy, automation, canSolve } = require('./policy.cjs');
const { Journal } = require('./journal.cjs');

const AUDITS = { 'agentic-human:audit': auditSource, 'agentic-human:audit-selftest': selfTestSource };
const ORDER = ['payment', 'destructive', 'message', 'commit'];
const MAX_HOLD_MS = 150_000;
const RESEND_MS = 24 * 3600_000;

// Every tool that may run. Anything else is refused, including tools a page registers (WebMCP).
const TOOLS = {
  read: ['browser_snapshot', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests',
    'browser_network_request', 'browser_wait_for', 'browser_find', 'browser_resize', 'browser_close', 'browser_emulate_media',
    'browser_verify_element_visible', 'browser_verify_list_visible', 'browser_verify_text_visible', 'browser_verify_value',
    'browser_generate_locator', 'browser_webmcp_list', 'browser_start_video', 'browser_stop_video', 'browser_start_tracing',
    'browser_stop_tracing', 'browser_video_chapter', 'browser_highlight', 'browser_hide_highlight', 'browser_pdf_save'],
  open: ['browser_navigate', 'browser_navigate_back', 'browser_navigate_forward', 'browser_reload', 'browser_tabs'],
  // The page layer checks these against the live page.
  act: ['browser_click', 'browser_hover', 'browser_type', 'browser_fill_form', 'browser_select_option', 'browser_press_key',
    'browser_press_sequentially', 'browser_drag', 'browser_check', 'browser_uncheck'],
  ask: ['browser_evaluate', 'browser_file_upload', 'browser_drop', 'browser_handle_dialog', 'browser_webmcp_call'],
};
const TOOL_KIND = new Map(Object.entries(TOOLS).flatMap(([kind, names]) => names.map(n => [n, kind])));

const no = (reason, extra) => ({ ok: false, reason, ...extra });
const visibleFields = fields => (fields || []).filter(f => !f.hidden && f.value !== '');
const strongest = kinds => ORDER.find(k => kinds.includes(k)) || null;

class Gate {
  /** ask(card) resolves to { decision: "allow" | "deny", note, remember }. */
  constructor({ dir, policy = new Policy(), ask = null, journal, now = () => new Date(), sleep, random = Math.random } = {}) {
    Object.assign(this, { dir, policy, askUser: ask, now, random });
    this.sleep = sleep || (ms => new Promise(r => setTimeout(r, ms)));
    this.journal = journal || new Journal({ dir, now, enabled: policy.rules.record });
    this.claim = {};
    this.mode = 'live'; // live | rehearse | perform
    this.plan = [];
    this.contract = null;
    this.paused = false;
    this.stopped = false;
    this.waiters = [];
    this.queue = Promise.resolve();
    this.last = null;
    this.seen = []; // page text the agent has received
    this.typed = new Map(); // what the agent typed -> user | page | unknown
    this.expectation = null;
    this.control = async () => {}; // set by whoever can reach the browser window
    this.solver = null; // the same, for automation mode: solves the CAPTCHA on the open page
    this.windowless = false; // the browser has no window the user could take over
  }

  /* ---------- where things come from ---------- */

  received(text) {
    this.seen.push(clean(text).toLowerCase());
    if (this.seen.length > 40) this.seen.shift();
  }
  hasSeen(text) {
    const t = clean(text).toLowerCase();
    return this.seen.some(s => s.includes(t));
  }
  /** Values the agent says the user gave it. Its word only, so the card calls it that. */
  fromUser(values) { for (const v of values) this.typed.set(clean(v), 'user'); }
  /** The headings of a page that the agent has not received. */
  unread(headings) { return this.seen.length ? headings.filter(h => !this.hasSeen(h)) : []; }
  noteTyped(text) {
    const value = clean(text);
    if (!value) return null;
    if (!this.typed.has(value)) this.typed.set(value, this.hasSeen(value) ? 'page' : 'unknown');
    return this.typed.get(value);
  }

  /** What should be true after the next approved action. Used once. */
  expect(expectation) { this.expectation = expectation; }
  expected() {
    const e = this.grant?.approved ? this.expectation : null;
    if (e) this.expectation = null;
    return e;
  }

  /**
   * Automation mode only. null means the user has to do it: the mode is off, nothing is set
   * up, or solving did not work. In a rehearsal nothing is solved, because that costs money.
   */
  async solveCaptcha() {
    if (!this.solver || this.mode === 'rehearse' || !canSolve(automation(this.policy.rules, this.policy.env))) return null;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    // Counted before the attempt: the agent can ask for this as often as it likes, and it costs money.
    if (!takePlace(path.join(this.dir, 'captcha-attempts.json'), this.policy.rules.captchaDailyLimit, this.now())) {
      this.journal.write('captcha-fallback', { reason: 'daily-limit' });
      return null;
    }
    this.begin({});
    this.grant = null; // an earlier yes must not cover what happens now
    const result = (await this.solver().catch(() => null)) || { ok: false, reason: 'page-error' };
    if (result.ok) return { ok: true, next: result.callback
      ? 'The CAPTCHA is solved and the page was told. It may have moved on. Take a new snapshot first.'
      : 'The CAPTCHA is solved. Take a new snapshot and go on. If the page still asks for it, call human_takeover without "captcha".' };
    this.grant = null;
    if (result.refused) return no(result.reason); // the user said no: do not ask them again another way
    this.journal.write('captcha-fallback', { reason: result.reason });
    return null;
  }
  /** One line per attempt. The page layer passes no key and no token. */
  captchaAttempt({ timestamp, type, provider, result, reason }) {
    this.journal.write('captcha', { attempt: { timestamp, type, provider, result, ...(reason && { reason }) } });
  }

  /** The user does a step by hand. Returns when they give the browser back. */
  async takeover(message, { captcha = false } = {}) {
    const solved = captcha ? await this.solveCaptcha() : null;
    if (solved) return solved;
    this.journal.write('takeover', { message });
    await this.control(true, message);
    try {
      const answer = await this.ask({ type: 'takeover', title: message || 'The agent needs you for a step', kind: '',
        why: `only you can do this${this.windowless ? '. The browser has no window now: run "agentic-human config set headless false" and restart to see it' : ''}` });
      this.journal.write('handed-back', { decision: answer.decision, note: answer.note });
      return answer.decision === 'allow'
        ? { ok: true, note: answer.note || '', next: 'The page may have changed. Take a new snapshot first.' }
        : no(answer.nobody ? this.refusalText(answer) : `The user skipped this step.${answer.note ? ` They wrote: "${answer.note}"` : ''}`);
    } finally {
      await this.control(false);
    }
  }

  /* ---------- pause and stop: only the user reaches these ---------- */

  setPaused(paused, by = 'user') {
    if (this.paused === paused) return;
    this.paused = paused;
    this.journal.write(paused ? 'paused' : 'resumed', { by });
    if (!paused) this.waiters.splice(0).forEach(go => go());
  }
  stop() {
    this.stopped = true;
    this.contract = null;
    this.journal.write('stopped');
    this.setPaused(false, 'stop');
  }
  async ready() {
    while (this.paused && !this.stopped) await new Promise(go => this.waiters.push(go));
    return this.stopped ? no('The user stopped the agent. Do nothing more in the browser and tell them where things stand.') : { ok: true };
  }

  /* ---------- asking ---------- */

  /** One question at a time. A missing or failing approver is a no. */
  ask(card) {
    const run = async () => {
      if (!this.askUser) return { decision: 'deny', note: '', nobody: true };
      try {
        const answer = await this.askUser({ ...card, claim: this.claim.element || this.claim.text || '' });
        return answer?.decision === 'allow' ? answer : { ...answer, decision: 'deny' };
      } catch (e) {
        return { decision: 'deny', note: '', nobody: true, error: e.message };
      }
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }
  refusalText(answer) {
    if (answer.nobody) return `Nobody could be asked, so this was not done${answer.error ? ` (${answer.error})` : ''}. Tell the user.`;
    return answer.note
      ? `The user said no, and wrote: "${answer.note}". Follow that instruction.`
      : 'The user said no. Leave everything as it is and ask what to change. Do not try another route.';
  }

  /* ---------- tools ---------- */

  /** What the agent says it is about to do. Shown next to what the page says. */
  begin(claim) { this.claim = claim || {}; }

  async checkTool(name, input = {}) {
    const ready = await this.ready();
    if (!ready.ok) return ready;
    this.begin({ tool: name, element: input.element || input.startElement || '', text: input.text, sources: input.sources });
    const kind = TOOL_KIND.get(name);
    if (!kind) return this.refuse(`"${name}" is not on the list of known browser tools.`, { tool: name });
    const url = name === 'browser_navigate' || (name === 'browser_tabs' && input.action === 'new') ? input.url : null;
    if (url) {
      const open = this.checkUrl(url);
      if (!open.ok) return open;
    }
    if (name === 'browser_press_key') {
      const key = normalizeKey(input.key);
      if (/(?:^|\+)F9$/i.test(key)) return this.refuse('F9 is the user\'s pause key.', { tool: name });
      return { ok: true, input: { ...input, key } };
    }
    if (kind !== 'ask') return { ok: true };
    if (name === 'browser_handle_dialog' && !input.accept) return { ok: true };

    const audit = name === 'browser_evaluate' && AUDITS[String(input.function || '').trim()];
    const what = {
      browser_evaluate: audit ? 'Run the page audit. It only reports.' : 'Run a script inside the page',
      browser_file_upload: 'Upload files', browser_drop: 'Drop files or data on the page',
      browser_handle_dialog: 'Accept the dialog the page is showing', browser_webmcp_call: 'Call a tool the page itself provides',
    }[name];
    const details = audit ? [] : Object.entries(input).filter(([k]) => k !== 'element')
      .map(([k, v]) => ({ name: k, value: typeof v === 'string' ? v : JSON.stringify(v) }));
    const answer = await this.ask({ type: 'tool', title: what, kind: 'commit', fields: forDisplay(details) });
    this.journal.write('tool', { tool: name, decision: answer.decision, by: 'user' });
    if (answer.decision !== 'allow') return no(this.refusalText(answer));
    this.grant = { at: this.now(), said: details.map(d => d.value), url: null, kind: 'commit', used: false };
    return { ok: true, input: audit ? { ...input, function: audit() } : input };
  }

  checkUrl(url) {
    if (!isAllowedUrl(url, this.policy.hosts))
      return this.refuse(refusal(url), { url });
    const profile = this.scheduler().isProfile(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    if (!profile) return { ok: true };
    const action = { host: hostOf(/:\/\//.test(url) ? url : `https://${url}`), key: fingerprint('profile_view', url) };
    const slot = this.cap('profile_view', action.host, action.key);
    if (slot.ok) this.scheduler().record('profile_view', action);
    return slot;
  }

  refuse(reason, data) {
    this.journal.write('refused', { reason, ...data });
    return no(reason);
  }

  /* ---------- caps ---------- */

  scheduler() {
    const { schedule } = this.policy.rules;
    const s = HumanBehaviorScheduler.forDataDir(this.dir, {
      ignoreHours: !schedule.workingHours || this.policy.settings.ignoreHours,
      defaults: {
        ...(!schedule.gaps && { delaySec: [0, 0], longBreak: { chance: 0, sec: [0, 0] } }),
        ...(!schedule.warmup && { warmup: [] }),
      },
    });
    s.now = this.now;
    return s;
  }
  cap(category, host, key) {
    const slot = this.scheduler().check(category, { host, key });
    if (!slot.ok) return this.refuse(`${slot.reason} Skip this action and tell the user.`, { category, host });
    if (slot.waitMs > MAX_HOLD_MS) return this.refuse('Taking a longer break. Stop and tell the user.', { category, host });
    return { ok: true, waitMs: slot.waitMs };
  }

  /* ---------- actions on the live page ---------- */

  /**
   * facts, read from the page: { action, url, visible, name, tag, type, submits,
   * payment, search, form: { action, method, fields }, href, key }.
   */
  assess(facts) {
    const labels = [facts.visible, facts.name].filter(Boolean);
    const kinds = [...labels, this.claim.element].map(riskOf);
    const unnamed = !labels.some(l => clean(l));
    // Putting the cursor in a field called "Message" sends nothing.
    let kind = facts.action === 'click' && facts.field ? null : strongest(kinds);
    let why = kind && 'its label';
    if (!kind && facts.action === 'press' && facts.submits && !facts.search) [kind, why] = ['message', 'Enter submits here'];
    if (!kind && facts.payment && (facts.submits || labels.some(isVague))) [kind, why] = ['payment', 'the page asks for payment details'];
    if (!kind && facts.action !== 'press' && facts.submits && !facts.search && facts.form?.method === 'post' && (unnamed || labels.some(isVague)))
      [kind, why] = ['commit', unnamed ? 'the button has no readable label' : 'the button does not say what it does'];
    if (facts.action === 'captcha') [kind, why] = [facts.payment ? 'payment' : kind || 'commit', 'the page runs its own code once the CAPTCHA is solved, and that can submit the form'];
    if (!kind && facts.action === 'drag') [kind, why] = [riskOf(facts.target), 'where it is dropped'];
    const visible = clean(facts.visible), name = clean(facts.name);
    const mislabelled = !!visible && !!name && riskOf(visible) !== riskOf(name) && !sameLabel(visible, name);
    return { kind, why, label: visible || name || '(no label)', mislabelled };
  }

  digest(facts) {
    return fingerprint(facts.action, hostOf(facts.url), clean(facts.visible), clean(facts.name), facts.tag, facts.type, facts.href,
      facts.key, facts.target, facts.form?.action, facts.form?.method,
      visibleFields(facts.form?.fields).map(f => [f.name, f.value]));
  }
  /** The same, without anything a page renews on each visit. */
  stepKey(facts) {
    return fingerprint(facts.action === 'press' ? 'press' : 'click', hostOf(facts.url), clean(facts.visible) || clean(facts.name),
      visibleFields(facts.form?.fields).filter(f => !SECRET.test(f.name)).map(f => [f.name, f.value]));
  }

  async checkAction(facts) {
    const ready = await this.ready();
    if (!ready.ok) return ready;
    this.grant = null;
    const host = hostOf(facts.url), { kind, why, label, mislabelled } = this.assess(facts);
    const ruling = this.policy.ruling(host, { kind, labels: [facts.visible, facts.name] });
    if (ruling === 'deny') return this.refuse(`Your site rules for ${host} do not allow "${label}".`, { host, label, kind });
    if (this.policy.site(host).access === 'read' && kind)
      return this.refuse(`${host} is set to read only.`, { host, label, kind });
    const review = await this.review(facts, { kind, label, host });
    if (review?.decision === 'deny') return this.refuse(`The reviewer refused "${label}": ${review.reason || 'no reason given'}.`, { host, label, kind });
    const needed = kind || ruling === 'ask' || review?.decision === 'ask';
    const said = [this.claim.element, this.claim.text, facts.visible, facts.name, facts.context,
      ...visibleFields(facts.form?.fields).map(f => f.value)].filter(Boolean);
    this.grant = { at: this.now(), said, url: facts.form?.action || facts.url, page: facts.url, kind, label, approved: false, digest: this.digest(facts) };
    if (!needed) return { ok: true, kind: null, digest: this.grant.digest };

    if (this.mode === 'rehearse') return this.rehearseStep(facts, { kind, label, host });
    const category = /\b(?:invite|invitation|connect)\b/i.test(label) ? 'invite' : kind === 'message' ? 'message' : 'other';
    const key = this.stepKey(facts);
    const slot = this.cap(category, host, key);
    if (!slot.ok) return slot;

    const before = this.journal.sentBefore(key, RESEND_MS);
    // In automation mode nothing given earlier covers a risky action: each one gets its own card.
    const strict = this.policy.rules.automationMode && !!kind;
    const card = {
      type: 'action', kind, title: `${{ press: `Press ${facts.key} in`, captcha: 'Tell the page its CAPTCHA is solved:' }[facts.action] || 'Click'} "${label}"`, host, once: strict,
      url: facts.url, why: why || (ruling === 'ask' ? 'your site rules' : review?.reason), visible: clean(facts.visible), name: clean(facts.name), mislabelled,
      destination: facts.form?.action || facts.href || '', fields: forDisplay(visibleFields(facts.form?.fields)),
      near: facts.near || '', twins: (facts.twins || []).map(t => t.near).filter(Boolean),
      guessed: visibleFields(facts.form?.fields).filter(f => this.typed.get(clean(f.value)) === 'unknown').map(f => f.name),
      unread: kind === 'commit' && this.unread(facts.headings || []).length, flinch: facts.flinch || [], amount: facts.amount || '',
      repeat: before && { at: before.at, outcome: before.outcome },
    };
    let by = null;
    // Payments and deletions are never covered by a wider permission given earlier.
    if (this.mode === 'perform' && this.takeStep(key)) by = strict ? null : 'plan';
    else if (!strict && !before && !mislabelled && !card.flinch.length) {
      if (ruling === 'allow') by = 'site rule';
      else if (review?.decision === 'allow') by = 'reviewer';
      else if (this.contractCovers(host, kind)) by = 'contract';
    }
    let answer = null;
    if (!by) {
      answer = await this.ask(card);
      if (answer.decision !== 'allow') {
        this.journal.write('declined', { label, host, kind, note: answer.note });
        if (answer.remember) this.policy.remember(host, 'deny', label);
        return no(this.refusalText(answer));
      }
      by = 'user';
      if (answer.remember && !strict && kind !== 'payment' && kind !== 'destructive') this.policy.remember(host, 'allow', label);
    }
    if (slot.waitMs) await this.sleep(slot.waitMs);
    Object.assign(this.grant, { approved: true, by, key, category, host, extra: [] });
    this.journal.write('approved', { label, host, kind, by, fields: card.fields });
    return { ok: true, kind, approved: true, digest: this.grant.digest, clutch: this.policy.rules.clutch.includes(kind) };
  }

  /** Called with the facts read again just before the input goes in. */
  stillSame(facts) {
    const g = this.grant;
    const did = () => {
      this.journal.write('did', { action: facts.action, label: clean(facts.visible) || clean(facts.name), host: hostOf(facts.url), where: facts.at, approved: !!g.approved });
      return { ok: true };
    };
    if (g && this.digest(facts) === g.digest) return did();
    // Nothing was approved, and still nothing needs to be: a clock or a counter moved.
    if (g && !g.approved && !g.rehearsal && !this.assess(facts).kind && hostOf(facts.url) === hostOf(g.page)) return did();
    this.grant = null;
    return this.refuse('The page changed after it was checked, so nothing was clicked. Take a new snapshot and look again.', { url: facts.url });
  }

  /* ---------- requests ---------- */

  /** request: { method, url, fields, readable, page }. Called while the request is held. */
  async checkRequest(request) {
    const host = hostOf(request.url), g = this.grant;
    let pathname = '/';
    try { pathname = new URL(request.url).pathname; } catch {}
    const shown = { method: request.method, host, path: pathname, fields: forDisplay(request.fields) };
    if (this.stopped) return no('The user stopped the agent.');
    if (this.mode === 'rehearse') {
      const step = this.plan.at(-1);
      if (step) (step.requests ||= []).push({ ...shown, names: request.fields.map(f => f.name) });
      this.journal.write('rehearsed-request', shown);
      return no('Held back: this is a rehearsal.', { rehearsal: true });
    }
    if (this.policy.site(hostOf(request.page)).access === 'read') return this.refuse(`${host} is set to read only.`, shown);
    const strict = this.policy.rules.automationMode;
    if (!(strict && g?.kind) && this.policy.writeAllowed(host, pathname)) return { ok: true, quiet: true };
    const mode = this.policy.rules.writeGuard;
    const extra = surprises(g?.said || [], request);
    const covered = g?.approved && (sameSite(request.url, g.url) || sameSite(request.url, g.page));
    if (covered && !extra.length) {
      this.journal.write('sent', { ...shown, label: g.label });
      return { ok: true };
    }
    if (mode === 'off' && !covered) return { ok: true, quiet: true };
    if (mode === 'block' && !covered) return this.refuse(`Nobody approved this ${request.method} to ${host}.`, shown);
    const answer = await this.ask({
      type: 'request', kind: g?.kind || 'commit', host, title: covered ? 'This sends more than you approved' : `Send data to ${host}`,
      why: covered ? 'the request does not match what you were shown' : 'the last action caused it, and nothing said it would send something',
      destination: `${request.method} ${request.url.split('?')[0]}`, fields: shown.fields, readable: request.readable, surprises: extra,
      button: g?.label || '', once: strict,
    });
    this.journal.write(answer.decision === 'allow' ? 'sent' : 'held-back', { ...shown, surprises: extra, by: 'user' });
    if (answer.decision !== 'allow') return no(this.refusalText(answer));
    if (answer.remember && !strict) this.policy.remember(host, 'writes', pathname);
    if (g) g.said.push(...extra.map(e => e.value));
    return { ok: true };
  }

  /* ---------- afterwards ---------- */

  /** results: { statuses: [200], failed, url, expect: true | false | null, evidence } */
  finish(results = {}) {
    const g = this.grant;
    if (!g?.approved || g.finished) return null;
    g.finished = true;
    const { statuses = [], failed = 0, expect = null } = results;
    let status = 'unknown';
    if (expect === true) status = 'confirmed';
    else if (statuses.some(s => s >= 400) || (failed && !statuses.length)) status = 'failed';
    else if (expect === false) status = 'unknown';
    else if (statuses.length) status = 'accepted';
    if (g.category) this.scheduler().record(g.category, { host: g.host, key: g.key });
    if (g.key) this.journal.markSent(g.key, status);
    const receipt = { label: g.label, host: g.host, kind: g.kind, by: g.by, status, statuses, evidence: results.evidence || '', url: results.url, ...(results.shots?.length && { shots: results.shots }) };
    this.last = this.journal.write('receipt', receipt);
    return receipt;
  }

  /* ---------- a permission for a whole task ---------- */

  async propose({ goal, hosts = [], actions = {}, minutes = 30 }) {
    const bad = hosts.filter(h => !isAllowedUrl(`https://${h}`, this.policy.hosts));
    if (bad.length) return this.refuse(`Not on the allowed host list: ${bad.join(', ')}.`);
    if (this.policy.rules.automationMode) return no('In automation mode every risky action is asked one by one, so there is no permission for a whole task. Just do the steps.');
    const counts = Object.fromEntries(Object.entries(actions).filter(([k, n]) => ['message', 'commit'].includes(k) && Number.isInteger(n) && n > 0));
    const mins = Math.min(Math.max(1, Number(minutes) || 30), 240);
    const answer = await this.ask({
      type: 'contract', kind: 'commit', title: goal || 'A task', why: 'payments and deletions will still be asked one by one',
      fields: [{ name: 'Sites', value: hosts.join(', ') }, ...Object.entries(counts).map(([name, n]) => ({ name, value: `up to ${n}` })), { name: 'Ends after', value: `${mins} minutes` }],
    });
    if (answer.decision !== 'allow') return no(this.refusalText(answer));
    this.contract = { goal, hosts, left: counts, until: this.now().getTime() + mins * 60_000 };
    this.journal.write('contract', { goal, hosts, counts, minutes: mins });
    return { ok: true, contract: this.contract };
  }
  contractCovers(host, kind) {
    const c = this.contract;
    if (!c || !['message', 'commit'].includes(kind) || this.now().getTime() > c.until || !c.hosts.includes(host) || !(c.left[kind] > 0)) return false;
    c.left[kind]--;
    return true;
  }

  /* ---------- rehearse, approve, perform ---------- */

  startRehearsal(goal = '') {
    Object.assign(this, { mode: 'rehearse', plan: [], planGoal: goal });
    this.journal.write('rehearsal', { goal });
    return { ok: true };
  }
  rehearseStep(facts, { kind, label, host }) {
    const step = { label, kind, host, url: facts.url, key: this.stepKey(facts), fields: forDisplay(visibleFields(facts.form?.fields)), requests: [] };
    this.plan.push(step);
    this.journal.write('rehearsed', step);
    // A form can be submitted for real, because its request is held back. Anything else is only noted.
    return facts.form?.method === 'post' && facts.submits
      ? (this.grant.rehearsal = true, { ok: true, kind, rehearsal: true, digest: this.grant.digest })
      : no(`Rehearsed "${label}" without clicking. Go on with the next step you can still reach, or call human_review_plan.`, { rehearsal: true });
  }
  async reviewPlan() {
    if (this.mode !== 'rehearse') return no('Start a rehearsal first.');
    if (!this.plan.length) { this.mode = 'live'; return no('Nothing was rehearsed that needs approval.'); }
    const answer = await this.ask({ type: 'plan', kind: strongest(this.plan.map(s => s.kind)) || 'commit', title: this.planGoal || 'The whole plan',
      steps: this.plan.map(({ label, host, kind, fields, requests }) => ({ label, host, kind, fields, requests })) });
    this.journal.write('plan', { decision: answer.decision, steps: this.plan.length, note: answer.note });
    this.mode = answer.decision === 'allow' ? 'perform' : 'live';
    if (this.mode === 'live') { this.plan = []; return no(this.refusalText(answer)); }
    this.planUntil = this.now().getTime() + 30 * 60_000;
    return { ok: true, steps: this.plan.length };
  }
  /** Steps run in the approved order, each once. A different value is a different step, and is asked again. */
  takeStep(key) {
    if (this.now().getTime() > this.planUntil || this.plan[0]?.key !== key) return false;
    this.plan.shift();
    if (!this.plan.length) this.mode = 'live';
    return true;
  }

  /* ---------- optional reviewer: any program, such as a model ---------- */

  review(facts, { kind, label, host }) {
    const { reviewer } = this.policy.rules;
    if (!reviewer) return null;
    return new Promise(resolve => {
      const [command, ...args] = reviewer.command;
      const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: (reviewer.timeoutSec || 30) * 1000 });
      let out = '';
      const ask = reason => resolve({ decision: 'ask', reason });
      child.on('error', () => ask('the reviewer could not start'));
      child.stdout.on('data', d => (out += d));
      child.stdin.on('error', () => {});
      child.on('close', () => {
        try {
          const { decision, reason } = JSON.parse(out);
          if (!['allow', 'ask', 'deny'].includes(decision)) return ask('the reviewer gave no clear answer');
          // In advise mode it can only make things stricter.
          resolve(decision === 'allow' && reviewer.mode !== 'decide' ? null : { decision, reason });
        } catch { ask('the reviewer gave no clear answer'); }
      });
      child.stdin.end(JSON.stringify({ kind, label, host, claim: this.claim.element, action: facts.action, fields: forDisplay(visibleFields(facts.form?.fields)) }));
    });
  }

  status() {
    return {
      mode: this.mode, paused: this.paused, stopped: this.stopped, contract: this.contract, stepsLeft: this.mode === 'perform' ? this.plan.length : undefined,
      today: this.scheduler().status().used, lastReceipt: this.last, log: path.relative(process.cwd(), this.journal.file),
    };
  }
}

module.exports = { Gate, TOOLS, TOOL_KIND, isSearch, isSubmitKey };
