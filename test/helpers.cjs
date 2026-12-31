'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Gate } = require('../scripts/gate.cjs');
const { Policy } = require('../scripts/policy.cjs');
const { Layer, patch, useLayer } = require('../scripts/calm-page.cjs');

const dirs = [];
process.on('exit', () => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'human test ')); dirs.push(d); return d; };

/** A gate whose user gives the listed answers, then says no. */
function makeGate({ config = {}, answers = [], dir = tempDir(), ...rest } = {}) {
  const cards = [], left = [...answers];
  const gate = new Gate({ dir, policy: new Policy({ env: {}, config }), sleep: async () => {},
    ask: async card => { cards.push(card); const a = left.shift() ?? 'deny'; return typeof a === 'string' ? { decision: a } : a; }, ...rest });
  return { gate, cards, dir, events: () => gate.journal.events };
}

const facts = over => ({ action: 'click', url: 'https://example.com/a', visible: '', name: '', tag: 'button', type: 'submit', submits: false, search: false,
  payment: false, editable: false, plain: true, href: null, form: null, twins: [], headings: [], amount: '', at: { x: 0, y: 0 }, ...over });
const form = (fields, over) => ({ action: 'https://example.com/send', method: 'post',
  fields: Object.entries(fields).map(([name, value]) => ({ name, label: name, value, hidden: false })), ...over });

/** A stand-in page and locator behind a real layer. "read" gives the facts on each look. */
function makePage({ read = () => ({}), gate, config = {}, env = { AGENTIC_HUMAN_SPEED: 'instant' }, box = { x: 0, y: 0, width: 10, height: 10 }, value, url = 'https://example.com/a', onMove, hidden = [] } = {}) {
  const log = [], moves = [], wheel = [], keys = [], drawn = [];
  const g = gate || makeGate({ config });
  const page = {
    url: () => url, isClosed: () => false, viewportSize: () => ({ width: 800, height: 600 }), context: () => undefined,
    evaluate: async (fn, arg) => { if (fn.name === 'draw') drawn.push(arg); return fn.name === 'findHiddenOrders' ? hidden : undefined; },
    mouse: { move: async (x, y) => { moves.push({ x, y }); await onMove?.(moves.length); }, wheel: async (_, dy) => wheel.push(dy) },
  };
  class Locator {
    page() { return page; }
    async evaluate(fn, arg) { return fn.name === 'readFacts' ? facts({ url, ...read(arg), action: arg.action, key: arg.key }) : null; }
    async scrollIntoViewIfNeeded() {}
    async boundingBox() { return box; }
    async inputValue() { return value; }
  }
  for (const n of ['click', 'dblclick', 'hover', 'setChecked', 'selectOption', 'fill', 'type', 'press', 'dragTo'])
    Locator.prototype[n] = async function (a) { log.push([n, a, moves.length]); };
  patch(Locator.prototype);
  const layer = new Layer({ gate: g.gate, policy: g.gate.policy, env });
  useLayer(layer);
  return { page, layer, locator: new Locator(), log, moves, wheel, keys, drawn, ...g };
}

module.exports = { tempDir, makeGate, makePage, facts, form };
