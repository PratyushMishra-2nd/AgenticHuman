'use strict';
// Mouse, typing, scrolling and profile links. Stand-ins only, no browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { MOUSE, maxBow, bezierPath, planSlip, scrollPlan } = require('../scripts/human-input.cjs');
const { patch, typingPlan, humanScroll, SPEEDS } = require('../scripts/calm-page.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pace-'));
process.env.AGENTIC_HUMAN_STATE = path.join(dir, 'approval.json');
process.env.AGENTIC_HUMAN_ARGS = '--ignore-hours';
process.env.AGENTIC_HUMAN_LIMITS = '';
test.after(() => fs.rmSync(dir, { recursive: true }));

/** Repeatable random numbers (mulberry32), so rates can be checked exactly. */
function seeded(seed = 1) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RUNS = 4000;
const near = (value, target, slack) => assert.ok(Math.abs(value - target) <= slack, `${value} not near ${target}`);

test('mouse: about 30% of moves overshoot by 3-8px and come back', () => {
  const random = seeded(2);
  let overshoots = 0;
  for (let i = 0; i < RUNS; i++) {
    const route = bezierPath({ x: 100, y: 100 }, { x: 400, y: 100 }, 20, { random });
    assert.deepEqual({ x: route.at(-1).x, y: route.at(-1).y }, { x: 400, y: 100 });
    if (route.length === 20) continue;
    overshoots++;
    const past = route[19].x - 400;
    assert.ok(past >= 3 && past <= 8, `overshoot ${past}`);
  }
  near(overshoots / RUNS, MOUSE.overshootChance, 0.03);
});

test('mouse: points tremble 1-3px, and 5-10% of moves hesitate 50-200ms mid-path', () => {
  const still = bezierPath({ x: 50, y: 50 }, { x: 50, y: 50 }, 20, { random: seeded(3) });
  for (const p of still.slice(0, -1)) {
    const off = Math.hypot(p.x - 50, p.y - 50);
    assert.ok(off >= 0.999 && off <= 3.001, `tremor ${off}`);
  }
  const random = seeded(4);
  let paused = 0;
  for (let i = 0; i < RUNS; i++) {
    const route = bezierPath({ x: 0, y: 0 }, { x: 300, y: 200 }, 30, { random });
    const stops = route.filter(p => p.pause);
    if (!stops.length) continue;
    paused++;
    assert.equal(stops.length, 1);
    assert.ok(stops[0].pause >= 50 && stops[0].pause <= 200);
    const at = route.indexOf(stops[0]) / route.length;
    assert.ok(at > 0.2 && at < 0.8, `pause at ${at}`);
  }
  assert.ok(paused / RUNS >= 0.05 && paused / RUNS <= 0.1, `hesitation share ${paused / RUNS}`);
});

test('mouse: short moves are nearly straight, long ones bowed, fast speed has no flourishes', () => {
  assert.equal(maxBow(10), 0.03);
  assert.ok(maxBow(100) < maxBow(300));
  assert.equal(maxBow(2000), 0.25);
  const bow = length => Math.max(...bezierPath({ x: 0, y: 500 }, { x: length, y: 500 }, 30,
    { random: seeded(5), flourish: false }).map(p => Math.abs(p.y - 500)));
  assert.ok(bow(20) <= 0.6);
  assert.ok(bow(600) > 30);
});

test('typing: pauses after punctuation and a slow first two characters', () => {
  const half = () => 0.5;
  const waits = typingPlan('abc, d', SPEEDS.calm, { random: half }).map(s => s.wait);
  assert.deepEqual(waits, [187.5, 187.5, 125, 125 + 275, 125 + 200, 125]);
  for (const mark of '.,;:!?') {
    const wait = typingPlan(`xx${mark}`, SPEEDS.calm, { random: seeded(6) })[2].wait;
    assert.ok(wait >= 50 + 150 && wait <= 200 + 400, `${mark} ${wait}`);
  }
});

test('typing: slips 4% inside words, 2% at the end, never on the first letter, half noticed late', () => {
  const random = seeded(7), chars = Array.from('word ');
  const seen = { inner: 0, end: 0, late: 0 };
  const N = 40_000;
  for (let i = 0; i < N; i++) {
    assert.equal(planSlip(chars, 0, random), null);
    const inner = planSlip(chars, 1, random);
    if (inner) { seen.inner++; if (inner.late) seen.late++; assert.ok(!inner.late || inner.late === 'r'); }
    const end = planSlip(chars, 3, random);
    if (end) { seen.end++; assert.equal(end.late, undefined); }
  }
  near(seen.inner / N, 0.04, 0.004);
  near(seen.end / N, 0.02, 0.003);
  near(seen.late / seen.inner, 0.5, 0.05);
});

test('scroll: 80-300px steps that slow down, add up exactly, sometimes going back', () => {
  const random = seeded(8);
  let corrections = 0, first = 0, last = 0;
  for (let i = 0; i < RUNS; i++) {
    const down = i % 2 ? 1 : -1;
    const dy = down * (200 + Math.floor(random() * 3000));
    const plan = scrollPlan(dy, random);
    assert.equal(plan.reduce((n, s) => n + s.dy, 0), dy);
    for (const s of plan) assert.ok(Math.abs(s.dy) >= 80 && Math.abs(s.dy) <= 300, `step ${s.dy} of ${dy}`);
    const back = plan.filter(s => Math.sign(s.dy) !== down);
    if (back.length) { corrections++; assert.ok(back.length === 1 && Math.abs(back[0].dy) <= 150); }
    const forward = plan.filter(s => Math.sign(s.dy) === down);
    if (forward.length >= 5) { first += Math.abs(forward[0].dy); last += Math.abs(forward.at(-2).dy); }
  }
  near(corrections / RUNS, 0.15, 0.02);
  assert.ok(first > last * 1.5, 'momentum decays');
  assert.deepEqual(scrollPlan(40), [{ dy: 40, wait: 16 }]);
  assert.deepEqual(scrollPlan(0), []);
});

/* ---------- through the patched locator ---------- */

function world({ speed = 'fast', info = {}, box = { x: 0, y: 0, width: 10, height: 10 }, value } = {}) {
  process.env.AGENTIC_HUMAN_SPEED = speed;
  const log = [], moves = [], wheel = [];
  const page = {
    isClosed: () => false,
    evaluate: async () => {},
    viewportSize: () => ({ width: 800, height: 600 }),
    mouse: {
      move: async (x, y) => moves.push({ x, y }),
      wheel: async (_, dy) => wheel.push(dy),
    },
  };
  class Locator {
    page() { return page; }
    async evaluate() { return { tag: 'button', type: 'text', label: '', search: '', plain: true, ...info }; }
    async scrollIntoViewIfNeeded() {}
    async boundingBox() { return box; }
    async inputValue() { return value; }
  }
  for (const n of ['click', 'dblclick', 'hover', 'setChecked', 'selectOption', 'fill', 'type', 'press'])
    Locator.prototype[n] = async function (a) { log.push([n, a, moves.length]); };
  patch(Locator.prototype);
  return { locator: new Locator(), page, log, moves, wheel };
}

test('a target below the window is reached with the wheel', async () => {
  const { locator, wheel } = world({ box: { x: 10, y: 2000, width: 10, height: 10 } });
  await locator.hover();
  assert.equal(wheel.reduce((a, b) => a + b, 0), 2000 + 5 - 300);
  assert.ok(wheel.length > 1);
  const visible = world();
  await visible.locator.hover();
  assert.deepEqual(visible.wheel, []);
  await humanScroll(visible.page, -500);
  assert.equal(visible.wheel.reduce((a, b) => a + b, 0), -500);
});

test('before a click the cursor hovers, moving 1-2px around the target', async () => {
  const { locator, moves, log } = world({ speed: 'calm', box: { x: 300, y: 300, width: 100, height: 40 } });
  await locator.click({});
  const [, options, count] = log[0];
  const target = { x: 300 + options.position.x, y: 300 + options.position.y };
  const [a, b, end] = moves.slice(count - 3, count);
  assert.deepEqual(end, target);
  for (const p of [a, b])
    for (const axis of ['x', 'y'])
      assert.ok(Math.abs(p[axis] - target[axis]) >= 1 && Math.abs(p[axis] - target[axis]) <= 2);
});

test('a slip noticed late is fixed with two Backspaces, and the result is checked', async t => {
  t.mock.method(Math, 'random', () => 0); // always slip, always notice late
  const { locator, log } = world({ speed: 'calm', info: { tag: 'textarea' }, value: 'abc' });
  await locator.fill('abc');
  assert.deepEqual(log.map(([n, a]) => (n === 'press' ? '<' : n === 'type' ? a : n)),
    ['fill', 'a', 'v', 'c', '<', '<', 'b', 'x', '<', 'c']);
  const wrong = world({ speed: 'calm', info: { tag: 'textarea' }, value: 'abcx' });
  await wrong.locator.fill('abc');
  assert.deepEqual(wrong.log.at(-1).slice(0, 2), ['fill', 'abc']);
});

test('clicking a profile link is counted and capped, other links are not', async () => {
  fs.writeFileSync(path.join(dir, 'limits.json'), JSON.stringify(
    { limits: { profile_view: 2 }, delaySec: [0, 0], longBreak: { chance: 0 }, accountSince: { '*': '2020-01-01' } }));
  const counted = () => JSON.parse(fs.readFileSync(path.join(dir, 'scheduler.json'), 'utf8')).counts;
  const link = name => world({ info: { label: name, href: `https://example.com/in/${name}` } });

  await world({ info: { label: 'Docs', href: 'https://example.com/docs' } }).locator.click({});
  assert.equal(fs.existsSync(path.join(dir, 'scheduler.json')), false);

  await link('ann').locator.click({});
  assert.equal(Object.values(counted())[0].profile_view, 1);
  await assert.rejects(link('ann').locator.click({}), /less than 10s/);
  await link('bob').locator.dblclick({});
  const third = link('cat');
  await assert.rejects(third.locator.click({}), /Stopped: Daily cap reached for profile_view/);
  assert.equal(third.log.length, 0, 'not clicked');
});

test('the tab being worked in is brought to the front before acting', async () => {
  const { locator, page, log, moves } = world();
  let frontedAt = null;
  page.bringToFront = async () => { frontedAt = moves.length + log.length; };
  await locator.click({});
  assert.equal(frontedAt, 0);
});

test('blank and error pages do not replace the noted host', async () => {
  const file = path.join(dir, 'page.json');
  const at = async url => { const w = world(); w.page.url = () => url; await w.locator.hover(); };
  await at('https://example.com/a');
  await at('chrome-error://chromewebdata/').catch(() => {});
  await at('about:blank');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).host, 'example.com');
});
