'use strict';
// MCP server for any client. It starts Playwright MCP behind it, puts the gate in
// front of every call, and adds the human_* tools. Asking through the client and
// falling back to a queue follows browser-use-permission-layer (Unlicense).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const { Gate, TOOL_KIND } = require('./gate.cjs');
const { Policy, automation } = require('./policy.cjs');
const { ApprovalWindow, cardText } = require('./approver.cjs');
const { listen } = require('./link.cjs');
const { Recorder, runRecipe, listRecipes } = require('./recipe.cjs');
const { Outreach } = require('./outreach.cjs');

const PLAYWRIGHT_MCP = '@playwright/mcp@0.0.83';
const VERSION = require('../package.json').version;
const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], ...(isError && { isError }) });

const tool = (name, description, properties = {}, required = [], readOnly = false) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
});
const string = description => ({ type: 'string', description });
const strings = description => ({ type: 'array', items: { type: 'string' }, description });
const HUMAN_TOOLS = [
  tool('human_status', 'Current mode, pause state, permissions left and the last receipt.', {}, [], true),
  tool('human_propose_task', 'Ask the user once for a limited permission: which sites, how many messages or confirmations, for how long. Payments and deletions are always asked one by one.', {
    goal: string('What the user wants done, in one line'), hosts: strings('Host names the task needs'),
    actions: { type: 'object', description: 'How many of each', properties: { message: { type: 'integer', minimum: 1 }, commit: { type: 'integer', minimum: 1 } }, additionalProperties: false },
    minutes: { type: 'integer', minimum: 1, maximum: 240 },
  }, ['goal', 'hosts', 'actions']),
  tool('human_rehearse', 'Start a rehearsal. Work through the task as usual; nothing that would change something leaves the browser. Then call human_review_plan.', { goal: string('What the user wants done, in one line') }, ['goal']),
  tool('human_review_plan', 'Show the user the rehearsed steps. If they agree, do the same steps again for real, in the same order and with the same values.'),
  tool('human_expect', 'Say what should be true after the next approved action. If it is not, you are stopped and told.', {
    text: string('Text that should appear'), gone: string('Text that should disappear'), url: string('Part of the address you expect') }),
  tool('human_takeover', 'Give the browser to the user for a step only they can do, such as a login, a code or a CAPTCHA. Waits until they give it back.', { message: string('What the user should do, in one line'),
    captcha: { type: 'boolean', description: 'true only when a CAPTCHA is the one thing in the way. If the user turned on automation mode, a provider tries first' } }, ['message']),
  tool('human_from_user', 'List values you will type that the user gave you, word for word. Anything else is marked on the approval card.', { values: strings('The exact values') }, ['values']),
  tool('human_record', 'Start or finish recording the steps that work, to repeat them later without a model.', { action: { type: 'string', enum: ['start', 'save', 'cancel'] }, name: string('Name of the recipe') }, ['action']),
  tool('human_replay', 'Run a saved recipe. Approvals still apply. Without a name, lists the recipes.', { name: string('Name of the recipe'), values: { type: 'object', description: 'New values for its variables', additionalProperties: { type: 'string' } } }),
  tool('human_outreach', 'Personal messages from a list the user prepared: get the next draft, then report it as sent or skipped. You send it yourself in the browser, and the user approves each one.', {
    campaign: string('Name of the campaign'), action: { type: 'string', enum: ['next', 'sent', 'skip', 'opt_out', 'status'] } }, ['campaign', 'action']),
];

/** How to start Playwright MCP on this machine: an installed copy, else npx. */
function playwrightCommand() {
  try {
    return [process.execPath, [path.join(path.dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js')]];
  } catch {}
  const args = ['--prefer-offline', '-y', PLAYWRIGHT_MCP];
  // npx.cmd needs a shell, which would mangle paths with spaces. npx-cli.js does not.
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  return process.platform === 'win32' && fs.existsSync(cli) ? [process.execPath, [cli, ...args]] : ['npx', args];
}

/** The same server with the browser from src/stealth, for automation mode. */
const stealthCommand = () => [process.execPath, [path.join(__dirname, 'stealth-server.cjs')]];

/**
 * Which browser to use. --session <name> keeps a separate profile, so that several agents can
 * run side by side. With --extension or --cdp-endpoint it is a browser the user already has open.
 */
function browserArgs(dir, given) {
  const args = [...given], at = args.findIndex(a => /^--session(=|$)/.test(a));
  let session = '';
  if (at >= 0) {
    session = args[at].includes('=') ? args[at].split('=')[1] : args[at + 1];
    if (!/^[\w-]{1,40}$/.test(session || '')) throw new Error('--session needs a name of letters, numbers, - and _');
    args.splice(at, args[at].includes('=') ? 1 : 2);
  }
  const has = (...names) => args.some(a => names.includes(a.split('=')[0]));
  const extension = has('--extension', '--cdp-endpoint');
  if (!extension && !has('--user-data-dir', '--isolated')) args.unshift('--user-data-dir', path.join(dir, session ? `profile-${session}` : 'profile'));
  return { args, extension };
}

const windowOptions = env => ({
  ...(env.AGENTIC_HUMAN_APPROVAL_LISTEN && { listenOn: env.AGENTIC_HUMAN_APPROVAL_LISTEN }),
  ...(env.AGENTIC_HUMAN_APPROVAL_HOST && { host: env.AGENTIC_HUMAN_APPROVAL_HOST }),
  ...(env.AGENTIC_HUMAN_APPROVAL_PORT && { port: Number(env.AGENTIC_HUMAN_APPROVAL_PORT) }),
});

class Proxy {
  constructor({ dir, args = [], env = process.env, input = process.stdin, output = process.stdout, command, ask, open }) {
    Object.assign(this, { dir, args, env, output, input, command });
    this.policy = new Policy({ env });
    this.gate = new Gate({ dir, policy: this.policy, ask: ask || (card => this.askUser(card)) });
    this.window = new ApprovalWindow({ gate: this.gate, timeoutMs: this.policy.rules.approvalTimeoutSec * 1000, ...(open && { open }), ...windowOptions(env) });
    this.gate.control = async (on, message) => this.link.peer()?.call('userControl', { on, message });
    this.gate.solver = async () => this.link.peer()?.call('solveCaptcha');
    this.recorder = new Recorder({ dir });
    this.calls = new Map(); // id sent to Playwright MCP -> what to do with the answer
    this.asking = new Map();
    this.next = 1;
    this.turn = Promise.resolve();
  }

  async start() {
    const gate = this.gate;
    this.link = await listen(Object.fromEntries(['ready', 'checkUrl', 'checkAction', 'stillSame', 'checkRequest', 'finish', 'setPaused', 'expected', 'unread', 'captchaPlace', 'captchaAttempt']
      .map(name => [name, args => gate[name](...(args || []))])));
    await this.window.start();
    // Only when asked to listen elsewhere: the user has to open this address by hand there.
    if (this.env.AGENTIC_HUMAN_APPROVAL_PORT) process.stderr.write(`AgenticHuman: approvals at ${this.window.url}\n`);
    process.stderr.write('AgenticHuman: ready. Questions the client cannot show open in a page on this computer.\n');

    const { args, extension } = browserArgs(this.dir, this.args);
    const auto = automation(this.policy.rules, this.env);
    const stealth = auto.on && !extension;
    if (auto.on && extension) process.stderr.write('AgenticHuman: automation mode does not change a browser you already have open.\n');
    this.gate.windowless = stealth && auto.headless !== 'false';
    const [command, base] = this.command || (stealth ? stealthCommand() : playwrightCommand());
    this.server = spawn(command, [...base, '--config', path.join(__dirname, 'mcp-config.json'),
      '--init-page', path.join(__dirname, 'calm-page.cjs'), '--timeout-action', '10000', ...args],
    { stdio: ['pipe', 'pipe', 'inherit'], env: { ...this.env, AGENTIC_HUMAN_GATE: this.link.address, ...(extension && { AGENTIC_HUMAN_OWN_BROWSER: '1' }) } });
    this.server.on('error', e => { process.stderr.write(`AgenticHuman: cannot start Playwright MCP: ${e.message}\n`); this.close(1); });
    this.server.on('exit', code => this.close(code || 0));
    this.server.stdin.on('error', () => {});
    readline.createInterface({ input: this.server.stdout }).on('line', line => this.fromServer(line));
    readline.createInterface({ input: this.input }).on('line', line => this.fromClient(line)).on('close', () => this.server.stdin.end());
  }
  close(code) {
    this.link?.close();
    this.window.close();
    this.onClose?.(code);
  }

  toClient(message) { this.output.write(`${JSON.stringify(message)}\n`); }
  toServer(message) { this.server.stdin.write(`${JSON.stringify(message)}\n`); }

  /* ---------- asking ---------- */

  async askUser(card) {
    const how = this.policy.rules.approvals;
    if (how !== 'window' && this.clientAsks) {
      const started = Date.now();
      const answer = await this.askClient(card);
      // A client running without a person cancels at once. The window can still reach the user.
      if (answer !== 'cancel' || how === 'client' || Date.now() - started > 500) return answer === 'cancel' ? { decision: 'deny', note: '' } : answer;
    }
    if (how === 'client') return { decision: 'deny', nobody: true, error: 'this client cannot ask the user' };
    return this.window.ask(card);
  }
  async askClient(card) {
    const id = `human-${this.next++}`;
    const reply = new Promise(resolve => this.asking.set(id, resolve));
    const done = card.type === 'takeover';
    this.toClient({ jsonrpc: '2.0', id, method: 'elicitation/create', params: {
      message: cardText(card),
      requestedSchema: { type: 'object', properties: {
        approve: { type: 'boolean', title: done ? 'I have done this' : 'Allow this once?', default: false },
        note: { type: 'string', title: 'If not, what should the agent do instead?' } }, required: ['approve'] },
    } });
    let timer;
    const result = await Promise.race([reply, new Promise(r => { timer = setTimeout(() => r(null), this.policy.rules.approvalTimeoutSec * 1000); })]);
    clearTimeout(timer);
    this.asking.delete(id);
    if (!result) return { decision: 'deny', nobody: true, error: 'no answer in time' };
    if (result.action === 'cancel') return 'cancel';
    return { decision: result.action === 'accept' && result.content?.approve === true ? 'allow' : 'deny', note: String(result.content?.note || '') };
  }

  /* ---------- messages ---------- */

  fromClient(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message.method && this.asking.has(message.id)) return this.asking.get(message.id)(message.result || { action: 'decline' });
    if (message.method === 'initialize') this.clientAsks = !!message.params?.capabilities?.elicitation;
    if (message.method !== 'tools/call') {
      if (message.id !== undefined && message.method) this.calls.set(message.id, { method: message.method });
      return this.toServer(message);
    }
    // One at a time: an approval must never be picked up by a call that runs beside it.
    this.turn = this.turn.then(() => this.call(message.params || {}))
      .catch(e => text(`Stopped: ${e.message}`, true))
      .then(result => this.toClient({ jsonrpc: '2.0', id: message.id, result }));
  }

  fromServer(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const call = message.method ? null : this.calls.get(message.id);
    if (call) this.calls.delete(message.id);
    if (call?.resolve) return call.resolve(message.error ? text(message.error.message, true) : message.result);
    if (call?.method === 'tools/list' && message.result)
      message.result.tools = [...message.result.tools.filter(t => TOOL_KIND.has(t.name)), ...HUMAN_TOOLS];
    if (call?.method === 'initialize' && message.result) message.result.serverInfo = { name: 'agentic-human', version: VERSION };
    this.toClient(message);
  }

  forward(name, args) {
    const id = `call-${this.next++}`;
    return new Promise(resolve => {
      this.calls.set(id, { resolve });
      this.toServer({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    });
  }

  async call({ name, arguments: args = {} }) {
    if (name?.startsWith('human_')) return this.human(name, args);
    const verdict = await this.gate.checkTool(name, args);
    if (!verdict.ok) return text(`Stopped: ${verdict.reason}`, true);
    if (verdict.waitMs) await new Promise(r => setTimeout(r, verdict.waitMs));
    const before = this.gate.last;
    const input = verdict.input || args;
    const typed = name === 'browser_type' ? [input.text] : name === 'browser_fill_form' ? (input.fields || []).filter(f => f.type === 'textbox').map(f => f.value) : [];
    const sources = typed.map(t => this.gate.noteTyped(t));
    const result = await this.forward(name, input);
    for (const part of result?.content || []) if (part.type === 'text') this.gate.received(part.text);
    if (!result?.isError) {
      this.recorder.note(name, input);
      if (name === 'browser_type' && this.policy.rules.overlays.ink && sources[0]) this.link.peer()?.call('ink', { source: sources[0] }).catch(() => {});
    }
    if (this.gate.last !== before) {
      const { status, statuses, label, host } = this.gate.last;
      const meaning = { confirmed: 'what you expected is on the page', accepted: `the site answered ${statuses.join(', ')}; that is not proof it worked, so check the page`,
        failed: 'it did not go through', unknown: 'it may or may not have gone through. Do not repeat it; check first' }[status];
      result.content = [...(result.content || []), { type: 'text', text: `Receipt: "${label}" on ${host}: ${status} (${meaning}).` }];
    }
    return result;
  }

  async human(name, args) {
    const g = this.gate;
    const reply = r => (r.ok ? text(r) : text(`Stopped: ${r.reason}`, true));
    if (g.stopped && name !== 'human_status') return reply(await g.ready());
    switch (name) {
      case 'human_status': return text(g.status());
      case 'human_propose_task': return reply(await g.propose(args));
      case 'human_rehearse': return reply({ ...g.startRehearsal(args.goal), next: 'Go through the task. Requests that change something are held back.' });
      case 'human_review_plan': {
        const r = await g.reviewPlan();
        return reply(r.ok ? { ...r, next: 'Now do the same steps for real, in the same order, with the same values.' } : r);
      }
      case 'human_expect':
        if (!args.text && !args.url && !args.gone) return text('Give text, gone or url.', true);
        g.expect(args);
        return text('Noted. It is checked after the next approved action.');
      case 'human_takeover': return reply(await g.takeover(args.message, { captcha: args.captcha === true }));
      case 'human_from_user': g.fromUser(args.values || []); return text('Noted.');
      case 'human_record':
        if (args.action === 'start') { this.recorder.start(args.name); return text('Recording. Steps that work are kept.'); }
        if (args.action === 'cancel') { this.recorder.cancel(); return text('Recording dropped.'); }
        return text(`Saved: ${this.recorder.save(args.name)}`);
      case 'human_replay':
        if (!args.name) return text({ recipes: listRecipes(this.dir) });
        return text(await runRecipe({ dir: this.dir, name: args.name, values: args.values, call: params => this.call(params) }));
      case 'human_outreach': return text(new Outreach({ dir: this.dir, name: args.campaign }).handle(args.action));
      default: return text(`Unknown tool ${name}`, true);
    }
  }
}

const dataDir = (env = process.env) => env.AGENTIC_HUMAN_HOME || path.join(os.homedir(), '.agentic-human');

module.exports = { Proxy, HUMAN_TOOLS, dataDir, playwrightCommand, stealthCommand, browserArgs, text };
