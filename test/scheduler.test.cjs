'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { HumanBehaviorScheduler } = require('../scripts/scheduler.cjs');
const { categorize, decide } = require('../scripts/guard.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-'));
test.after(() => fs.rmSync(root, { recursive: true }));
const fresh = () => fs.mkdtempSync(path.join(root, 'd-'));
const P = 'mcp__plugin_agentic-human_browser__';

const OLD = { '*': '2020-01-01' }; // past the warm-up
// Monday 2026-12-28 10:00 local time, in the morning peak
function make(dir, config, extra = {}) {
  const clock = { at: new Date(2026, 11, 28, 10, 0) };
  const s = new HumanBehaviorScheduler({
    file: path.join(dir, 'scheduler.json'), config: { accountSince: OLD, ...config },
    now: () => clock.at, random: () => 0.5, ...extra,
  });
  return [s, clock];
}

test('caps survive a restart and reset the next day', () => {
  const dir = fresh(), config = { limits: { invite: 2 } };
  const [first] = make(dir, config);
  first.record('invite');
  first.record('invite');
  const [second, clock] = make(dir, config);
  assert.match(second.check('invite').reason, /cap/);
  assert.equal(second.check('message').ok, true);
  clock.at = new Date(2026, 11, 29, 10, 0);
  assert.equal(second.check('invite').ok, true);
});

test('gap of 60-120s after an action, with an occasional longer break', () => {
  const [s] = make(fresh());
  assert.equal(s.check('message').waitMs, 0);
  s.record('message');
  assert.equal(s.check('message').waitMs, 90_000);
  const [breaks] = make(fresh(), {}, { random: () => 0 }); // 0 is below the break chance
  breaks.record('message');
  assert.equal(breaks.check('message').waitMs, 360_000);
});

test('working hours and weekends, unless ignored', () => {
  const [s, clock] = make(fresh());
  for (const at of [new Date(2026, 11, 28, 8, 59), new Date(2026, 11, 28, 18, 0), new Date(2027, 0, 2, 10, 0)]) {
    clock.at = at;
    assert.match(s.check('message').reason, /working hours/);
    s.ignoreHours = true;
    assert.equal(s.check('message').ok, true);
    s.ignoreHours = false;
  }
});

test('a damaged state file or bad limits stop the run', () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, 'scheduler.json'), '{nope');
  assert.throws(() => make(dir)[0].check('message'), SyntaxError);
  assert.throws(() => make(fresh(), { limits: { invite: -1 } }), /Limits/);
});

test('calls are sorted into caps', () => {
  const cat = (tool, input) => categorize(P + tool, input);
  assert.equal(cat('browser_click', { element: 'Connect' }), 'invite');
  assert.equal(cat('browser_click', { element: 'Send invitation' }), 'invite');
  assert.equal(cat('browser_click', { element: 'Send' }), 'message');
  assert.equal(cat('browser_click', { element: 'Delete' }), 'other');
  assert.equal(cat('browser_click', { element: 'Inbox' }), null);
  assert.equal(cat('browser_press_key', { key: 'Control+Enter' }), 'message');
  assert.equal(cat('browser_navigate', { url: 'https://example.com/in/someone' }), 'profile_view');
  assert.equal(cat('browser_navigate', { url: 'example.com/in/someone' }), 'profile_view');
  assert.equal(cat('browser_navigate', { url: 'https://example.com/inbox' }), null);
  assert.equal(decide(P + 'browser_click', { element: 'Connect' })[0], 'ask');
});

test('hook: counts after the call, then refuses at the cap', () => {
  const dir = fresh();
  const { hook, approval, decision } = hookIn(dir, { limits: { message: 1 } });
  assert.equal(decision(hook('PreToolUse')), 'ask'); // asking alone does not count
  assert.equal(decision(hook('PreToolUse')), 'ask');
  assert.equal(hook('PostToolUse').status, 0);
  assert.equal(decision(hook('PreToolUse', { target: 'e2' })), 'deny');
  assert.equal(JSON.parse(fs.readFileSync(approval)).asked, false);
});

function hookIn(dir, config) {
  fs.writeFileSync(path.join(dir, 'limits.json'), JSON.stringify(
    { delaySec: [0, 0], longBreak: { chance: 0 }, accountSince: OLD, ...config }));
  const approval = path.join(dir, 'approval.json');
  const env = { ...process.env, AGENTIC_HUMAN_ARGS: '--ignore-hours', AGENTIC_HUMAN_LIMITS: '' };
  const hook = (event, input = {}, extra = {}) => spawnSync(process.execPath, [path.join(__dirname, '../scripts/guard.cjs'), approval], {
    input: JSON.stringify({ hook_event_name: event, tool_name: P + 'browser_click', tool_input: { element: 'Send', target: 'e1', ...input }, ...extra }),
    encoding: 'utf8', env,
  });
  const output = r => JSON.parse(r.stdout).hookSpecificOutput;
  return { hook, approval, decision: r => output(r).permissionDecision, reason: r => output(r).permissionDecisionReason };
}

test('a declined prompt and a page-layer refusal do not count', () => {
  const dir = fresh();
  const { hook, decision } = hookIn(dir, { limits: { message: 1 } });
  for (let i = 0; i < 3; i++) assert.equal(decision(hook('PreToolUse')), 'ask'); // declined: no event follows
  assert.equal(fs.existsSync(path.join(dir, 'scheduler.json')), false);
  hook('PostToolUseFailure', {}, { error: 'Error: Stopped: the button labelled "Send" needs the user\'s approval.' });
  assert.equal(fs.existsSync(path.join(dir, 'scheduler.json')), false);
  hook('PostToolUseFailure', {}, { error: 'TimeoutError: navigation' }); // may have gone through
  assert.match(fs.readFileSync(path.join(dir, 'scheduler.json'), 'utf8'), /"message": 1/);
});

test('the same action within 10 seconds is refused and counted once', () => {
  const [s, clock] = make(fresh());
  const action = { host: 'a.test', key: 'k1' };
  s.record('message', action);
  s.record('message', action);
  assert.equal(s.status().used.message, 1);
  clock.at = new Date(clock.at.getTime() + 9_000);
  assert.match(s.check('message', action).reason, /less than 10s/);
  assert.equal(s.check('message', { host: 'a.test', key: 'k2' }).ok, true);
  clock.at = new Date(clock.at.getTime() + 2_000);
  assert.equal(s.check('message', action).ok, true);
});

test('lunch allows 40% of the cap, peaks all of it, other hours 70%', () => {
  const [s, clock] = make(fresh(), { limits: { message: 10 } });
  const at = (h, m = 0) => { clock.at = new Date(2026, 11, 28, h, m); return s.check('message'); };
  for (let i = 0; i < 4; i++) s.record('message');
  assert.match(at(12, 30).reason, /4 of 4 \(time of day 0\.4x\)/);
  assert.equal(at(11).ok, true);
  assert.equal(at(14).ok, true);
  assert.deepEqual([9, 10, 12, 13, 15, 17].map(h => s.timeFactor(new Date(2026, 11, 28, h))), [0.7, 1, 0.4, 0.4, 1, 0.7]);
  assert.equal(s.timeFactor(new Date(2026, 11, 28, 13, 30)), 0.7);
  s.ignoreHours = true;
  assert.equal(at(12, 30).ok, true);
});

test('warm-up: 0.3x in week one, 0.6x in week two, then full, remembered across restarts', () => {
  const dir = fresh();
  const [first] = make(dir, { accountSince: {}, limits: { message: 10 } });
  for (let i = 0; i < 3; i++) first.record('message', { host: 'a.test' });
  const [s, clock] = make(dir, { accountSince: {}, limits: { message: 10 } });
  assert.match(s.check('message', { host: 'a.test' }).reason, /3 of 3 \(warm-up 0\.3x\)/);
  const factor = day => s.warmupFactor('a.test', s.load(), new Date(2026, 11, 27 + day, 10));
  assert.deepEqual([1, 7, 8, 14, 15, 90].map(factor), [0.3, 0.3, 0.6, 0.6, 1, 1]);
  const [old] = make(dir, { accountSince: { 'a.test': '2025-01-01' } });
  assert.equal(old.warmupFactor('a.test'), 1);
  assert.equal(old.warmupFactor('new.test'), 0.3);
  clock.at = new Date(2027, 0, 11, 10);
  assert.equal(s.check('message', { host: 'a.test' }).ok, true);
});

test('each host has its own cap inside the overall one', () => {
  const [s] = make(fresh(), { limits: { message: 3 }, hostLimits: { 'a.test': { message: 1 } } });
  s.record('message', { host: 'a.test' });
  assert.match(s.check('message', { host: 'a.test' }).reason, /on a\.test: 1 of 1/);
  assert.equal(s.check('message', { host: 'b.test' }).ok, true);
  s.record('message', { host: 'b.test' });
  s.record('message', { host: 'b.test' });
  assert.match(s.check('message', { host: 'c.test' }).reason, /on all hosts: 3 of 3/);
});

test('hook: per-host cap uses the host the page layer noted', () => {
  const dir = fresh();
  const { hook, decision, reason } = hookIn(dir, { hostLimits: { 'a.test': { message: 1 } } });
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ host: 'a.test' }));
  hook('PostToolUse');
  assert.match(reason(hook('PreToolUse', { target: 'e2' })), /on a\.test/);
  assert.match(reason(hook('PreToolUse')), /less than 10s/);
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ host: 'b.test' }));
  assert.equal(decision(hook('PreToolUse', { target: 'e3' })), 'ask');
});
