'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { decide } = require('../scripts/guard.cjs');
const P = 'mcp__plugin_agentic-human_browser__';
const d = (tool, input) => decide(P + tool, input)[0];

test('risky clicks ask, ordinary clicks pass, unlabelled clicks are denied', () => {
  for (const element of ['Send', 'Send ‪(Ctrl-Enter)‬', 'Place your order', 'Delete forever', 'Pay ₹499', 'Accept all'])
    assert.equal(d('browser_click', { element, target: 'e1' }), 'ask', element);
  for (const element of ['Compose', 'Inbox', 'Sent', 'Sign in', 'Next page'])
    assert.equal(d('browser_click', { element, target: 'e1' }), 'pass', element);
  assert.equal(d('browser_click', { target: 'e1' }), 'deny');
});

test('other routes to a submit are covered', () => {
  assert.equal(d('browser_press_key', { key: 'Control+Enter' }), 'ask');
  assert.equal(d('browser_press_key', { key: 'ArrowDown' }), 'pass');
  assert.equal(d('browser_type', { element: 'Message', text: 'hi', submit: true }), 'ask');
  assert.equal(d('browser_type', { element: 'Search box', text: 'hi', submit: true }), 'pass');
  assert.equal(d('browser_type', { element: 'Message', text: 'send it' }), 'pass');
  assert.equal(d('browser_run_code_unsafe', { code: '' }), 'deny');
  assert.equal(d('browser_handle_dialog', { accept: true }), 'ask');
});

test('hook process: writes the decision, and blocks on bad input', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard test '));
  const file = path.join(dir, 'new', 'approval.json');
  const env = { ...process.env, AGENTIC_HUMAN_ARGS: '--ignore-hours', AGENTIC_HUMAN_LIMITS: '' };
  const run = input => spawnSync(process.execPath, [path.join(__dirname, '../scripts/guard.cjs'), file], { input, encoding: 'utf8', env });
  const click = element => run(JSON.stringify({ tool_name: P + 'browser_click', tool_input: { element, target: 'e1' } }));
  assert.equal(JSON.parse(click('Send').stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(JSON.parse(fs.readFileSync(file)).asked, true);
  assert.equal(click('Inbox').stdout, '');
  assert.equal(JSON.parse(fs.readFileSync(file)).asked, false);
  assert.equal(run('not json').status, 2);
  fs.rmSync(dir, { recursive: true });
});
