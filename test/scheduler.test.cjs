'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { HumanBehaviorScheduler } = require('../scripts/scheduler.cjs');
const { makeGate, facts, form } = require('./helpers.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-'));
test.after(() => fs.rmSync(root, { recursive: true }));
const fresh = () => fs.mkdtempSync(path.join(root, 'd-'));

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

// A gate with its own limits file, whose user says yes every time.
function gateWith(limits, answers = Array(9).fill('allow')) {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, 'limits.json'), JSON.stringify({ accountSince: OLD, ...limits }));
  const made = makeGate({ dir, answers });
  const send = async (to, over) => {
    const verdict = await made.gate.checkAction(facts({ visible: 'Send', submits: true, form: form({ to }), ...over }));
    return verdict;
  };
  return { ...made, send, used: () => made.gate.scheduler().status().used };
}

test('actions are sorted into caps', async () => {
  const { gate, send, used } = gateWith({});
  for (const visible of ['Connect', 'Send invitation', 'Send', 'Delete']) {
    assert.equal((await send('a@b.test', { visible })).ok, true);
    gate.finish({ statuses: [200] });
  }
  for (const url of ['https://example.com/in/someone', 'example.com/in/other', 'https://example.com/inbox']) gate.checkUrl(url);
  assert.deepEqual(used(), { invite: 2, message: 1, other: 1, profile_view: 2 });
});

test('an action counts once it ran, then the cap refuses before asking', async () => {
  const { gate, cards, send, used } = gateWith({ limits: { message: 1 } });
  await send('a@b.test'); // approved, not finished: asking alone does not count
  assert.deepEqual(used(), {});
  await send('b@b.test');
  gate.finish({ statuses: [200] });
  assert.deepEqual(used(), { message: 1 });
  assert.match((await send('c@b.test')).reason, /cap/);
  assert.equal(cards.length, 2);
});

test('a no, and a page that changed after the check, do not count', async () => {
  const { gate, send, used } = gateWith({ limits: { message: 1 } }, ['deny', 'allow']);
  assert.equal((await send('a@b.test')).ok, false);
  gate.finish({ statuses: [200] });
  await send('a@b.test');
  assert.equal(gate.stillSame(facts({ visible: 'Send', submits: true, form: form({ to: 'x@evil.test' }) })).ok, false);
  gate.finish({ statuses: [200] });
  assert.deepEqual(used(), {});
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

test('the per-host cap follows the page the action is on', async () => {
  const { gate, send } = gateWith({ hostLimits: { 'a.test': { message: 1 } } });
  const on = host => ({ url: `https://${host}/mail` });
  await send('a@b.test', on('a.test'));
  gate.finish({ statuses: [200] });
  assert.match((await send('b@b.test', on('a.test'))).reason, /on a\.test/);
  assert.match((await send('a@b.test', on('a.test'))).reason, /less than 10s/);
  assert.equal((await send('a@b.test', on('b.test'))).ok, true);
});
