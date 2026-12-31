'use strict';
// Mouse paths, click points, typing slips and scroll steps. Pure functions, so
// they can be tested without a browser. They make the agent's input look and feel
// less mechanical. They do not hide automation: see /audit-page.

const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

const MOUSE = {
  overshootChance: 0.3,
  overshootPx: [3, 8],
  tremorPx: [1, 3],
  hesitationChance: 0.08, // per movement
  hesitationMs: [50, 200],
  shortPx: 30, // below this the path is nearly straight
};

const TYPING = {
  innerTypoRate: 0.04, // letters with a letter on both sides
  endTypoRate: 0.02, // last letter of a word
  lateFixShare: 0.5, // noticed one letter late: two Backspaces
  slowStartChars: 2,
  slowStartFactor: 1.5,
};

const SCROLL = { stepPx: [80, 300], decay: 0.82, correctionChance: 0.15, correctionPx: [80, 150], correctionMinPx: 200 };

const between = (a, b, random = Math.random) => a + random() * (b - a);
const clamp = (n, low, high) => Math.min(Math.max(n, low), high);

function cubicBezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const a = u ** 3, b = 3 * u ** 2 * t, c = 3 * u * t ** 2, d = t ** 3;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** How far the control points may sit from the straight line, as a share of its length. */
const maxBow = distance =>
  distance < MOUSE.shortPx ? 0.03 : Math.min(0.25, 0.08 + ((distance - MOUSE.shortPx) / 370) * 0.17);

/**
 * Eased curve with random control points, ending exactly on `to` and staying on
 * screen. With `flourish`, points tremble a little, some moves run past the target
 * and come back, and a few stop briefly on the way (a point with `pause` in ms).
 */
function bezierPath(from, to, steps, { random = Math.random, viewport = null, flourish = true } = {}) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const ux = distance ? dx / distance : 0, uy = distance ? dy / distance : 0;
  const maxX = viewport ? viewport.width - 1 : Infinity, maxY = viewport ? viewport.height - 1 : Infinity;
  const onScreen = p => ({ x: clamp(p.x, 0, maxX), y: clamp(p.y, 0, maxY) });

  let end = to;
  if (flourish && distance >= MOUSE.shortPx && random() < MOUSE.overshootChance) {
    const past = between(...MOUSE.overshootPx, random);
    end = onScreen({ x: to.x + ux * past, y: to.y + uy * past });
  }

  const bow = maxBow(distance);
  const control = fraction => {
    const side = random() < 0.5 ? -1 : 1;
    const offset = side * between(bow * 0.4, bow, random) * distance;
    return { x: from.x + dx * fraction - uy * offset, y: from.y + dy * fraction + ux * offset };
  };
  const c1 = control(between(0.2, 0.4, random)), c2 = control(between(0.6, 0.8, random));

  const path = [];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const p = cubicBezier(from, c1, c2, end, t * t * (3 - 2 * t));
    if (flourish) {
      const angle = between(0, 2 * Math.PI, random), size = between(...MOUSE.tremorPx, random);
      p.x += Math.cos(angle) * size;
      p.y += Math.sin(angle) * size;
    }
    path.push(onScreen(p));
  }
  if (end !== to) {
    path.push({ ...end });
    for (const back of [0.6, 0.25]) path.push({ x: to.x + (end.x - to.x) * back, y: to.y + (end.y - to.y) * back });
  }
  path.push({ x: to.x, y: to.y });

  if (flourish && path.length >= 5 && random() < MOUSE.hesitationChance)
    path[Math.floor(path.length * between(0.3, 0.7, random))].pause = between(...MOUSE.hesitationMs, random);
  return path;
}

/** A point in a width x height box, near the centre and never at the edge. */
function pickPoint({ width, height }, random = Math.random) {
  // Mean of three draws gives a bell shape around 0.5.
  const spread = () => clamp(0.5 + ((random() + random() + random()) / 3 - 0.5) * 0.8, 0.15, 0.85);
  return { x: width * spread(), y: height * spread() };
}

/** An adjacent QWERTY key in the same case, or null. */
function neighbourKey(char, random = Math.random) {
  const lower = char.toLowerCase();
  const row = KEY_ROWS.find(r => r.includes(lower));
  if (!row || lower.length !== 1) return null;
  const i = row.indexOf(lower);
  const options = [row[i - 1], row[i + 1]].filter(Boolean);
  const wrong = options[Math.floor(random() * options.length)];
  return char === lower ? wrong : wrong.toUpperCase();
}

/**
 * The slip to make when typing chars[i], or null. `typo` is typed first. `late`,
 * if present, is the next letter, typed before the mistake is noticed.
 */
function planSlip(chars, i, random = Math.random) {
  const letter = c => /^[a-z]$/i.test(c || '');
  if (!letter(chars[i]) || !letter(chars[i - 1])) return null; // never a word's first letter
  const rate = letter(chars[i + 1]) ? TYPING.innerTypoRate : TYPING.endTypoRate;
  if (random() >= rate) return null;
  const typo = neighbourKey(chars[i], random);
  const late = letter(chars[i + 1]) && random() < TYPING.lateFixShare ? chars[i + 1] : null;
  return { typo, ...(late && { late }) };
}

/** Wheel steps that add up to exactly `dy`: fast first, slowing down, sometimes going too far. */
function scrollPlan(dy, random = Math.random) {
  const [min, max] = SCROLL.stepPx;
  const sign = Math.sign(dy);
  let remaining = Math.abs(Math.round(dy));
  if (!remaining) return [];
  const correction = remaining >= SCROLL.correctionMinPx && random() < SCROLL.correctionChance
    ? Math.round(between(...SCROLL.correctionPx, random)) : 0;
  remaining += correction;

  const plan = [];
  let momentum = between(220, max, random);
  let wait = 16;
  while (remaining > 0) {
    let step = Math.round(clamp(momentum * between(0.85, 1.15, random), min, max));
    // Never leave a last step smaller than the minimum.
    if (remaining - step < min) step = remaining <= max ? remaining : remaining - min;
    plan.push({ dy: sign * step, wait });
    remaining -= step;
    momentum *= SCROLL.decay;
    wait += between(4, 12, random);
  }
  if (correction) plan.push({ dy: -sign * correction, wait: between(120, 260, random) });
  return plan;
}

/** Repeatable random numbers (mulberry32) for tests and demos. */
function seeded(seed) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// How different people move. "time" scales every pause, "reach" how long moves take.
const PERSONALITIES = {
  steady: { time: 1, reach: 1, typing: 1 },
  careful: { time: 1.4, reach: 1.25, typing: 1.2 },
  brisk: { time: 0.6, reach: 0.75, typing: 0.7 },
  relaxed: { time: 1.2, reach: 1.1, typing: 1.1 },
};

/** Share of the usual move time: far and small targets take longer (Fitts's law). */
const reachFactor = (distance, size) => Math.min(1.6, 0.35 + 0.17 * Math.log2(distance / Math.max(8, size) + 1));

module.exports = { seeded, PERSONALITIES, reachFactor, MOUSE, TYPING, SCROLL, between, clamp, cubicBezier, maxBow, bezierPath, pickPoint, neighbourKey, planSlip, scrollPlan };
