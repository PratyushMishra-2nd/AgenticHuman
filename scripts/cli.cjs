#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dataDir } = require('./proxy.cjs');

const HELP = `agentic-human: see and approve what your browser agent really sends

  mcp [Playwright MCP options]          Start the MCP server (your client runs this)
      --session <name>                  A separate browser, to run several agents side by side
      --extension                       Your own open Chrome, through the Playwright Extension
  init [client] [--write]               Show, or write, the settings for a client:
                                        ${'claude, cursor, vscode, codex, gemini, windsurf, claude-desktop'}
  doctor [--verbose]                    Check this computer, and with --verbose automation mode
  config set <key> <value>              automationMode, captchaProvider, captchaApiKey,
                                        captchaDailyLimit or headless
  site <host> [--read | --deny]         Allow a site, allow reading only, or block it
  log [show | html | clip | verify | head] [file]
                                        The newest run, unless you name a file
  recipe [list | test <name>]           Saved recipes, or one as a Playwright test
  routine add <name> --at 09:00 [--days mon,tue]
        --recipe <recipe>               Repeat recorded steps, without a model
        --task "..." --agent "claude -p"  Or give your own agent program a task
  routine [list | remove <name> | run]
  outreach <name> --list people.csv --template message.txt
  practice [port]                       Local practice pages, the attack suite and the stop drill

Settings and logs are in ${dataDir()}`;

const say = text => process.stdout.write(`${text}\n`);
function options(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { out._.push(argv[i]); continue; }
    const [key, inline] = argv[i].slice(2).split(/=(.*)/s);
    out[key] = inline ?? (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return out;
}

/* ---------- setting up clients ---------- */

const home = (...p) => path.join(os.homedir(), ...p);
const appData = (...p) => (process.platform === 'win32' ? path.join(process.env.APPDATA || home('AppData', 'Roaming'), ...p)
  : process.platform === 'darwin' ? home('Library', 'Application Support', ...p) : home('.config', ...p));
const CLIENTS = {
  cursor: { file: () => home('.cursor', 'mcp.json'), key: 'mcpServers' },
  windsurf: { file: () => home('.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers' },
  gemini: { file: () => home('.gemini', 'settings.json'), key: 'mcpServers' },
  'claude-desktop': { file: () => appData('Claude', 'claude_desktop_config.json'), key: 'mcpServers' },
  vscode: { file: () => appData('Code', 'User', 'mcp.json'), key: 'servers', extra: { type: 'stdio' } },
  codex: { file: () => home('.codex', 'config.toml'), toml: true },
  claude: { command: true },
};
function init(client, write) {
  const server = { command: process.execPath, args: [__filename, 'mcp'] };
  if (!client) return say(`Name a client: ${Object.keys(CLIENTS).join(', ')}\n\nAny other client takes this:\n${JSON.stringify({ 'agentic-human': server }, null, 2)}`);
  const c = CLIENTS[client];
  if (!c) throw new Error(`Unknown client "${client}". Known: ${Object.keys(CLIENTS).join(', ')}`);
  if (c.command) return say(`Run this:\n\nclaude mcp add --scope user agentic-human -- "${server.command}" "${__filename}" mcp`);
  const file = c.file(), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let next;
  if (c.toml) {
    if (/^\[mcp_servers\.agentic-human\]/m.test(old)) return say(`Already set up in ${file}`);
    next = `${old}${old && !old.endsWith('\n') ? '\n' : ''}\n[mcp_servers.agentic-human]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n`;
  } else {
    let json;
    try { json = old.trim() ? JSON.parse(old) : {}; } catch { throw new Error(`${file} has comments or an error, so it was not touched. Add this by hand under "${c.key}":\n${JSON.stringify({ 'agentic-human': { ...c.extra, ...server } }, null, 2)}`); }
    json[c.key] = { ...json[c.key], 'agentic-human': { ...c.extra, ...server } };
    next = `${JSON.stringify(json, null, 2)}\n`;
  }
  if (!write) return say(`Would write ${file}. Add --write to do it.\n\n${c.toml ? next.slice(old.length).trim() : JSON.stringify({ [c.key]: { 'agentic-human': { ...c.extra, ...server } } }, null, 2)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (old) fs.writeFileSync(`${file}.before-agentic-human`, old);
  fs.writeFileSync(file, next);
  return say(`Written: ${file}${old ? `\nThe old file is in ${file}.before-agentic-human` : ''}\nRestart ${client}.`);
}

function doctor({ verbose } = {}) {
  const { Policy, configFile } = require('./policy.cjs');
  const { playwrightCommand } = require('./proxy.cjs');
  const ok = (good, text) => say(`${good ? 'ok ' : 'NO '} ${text}`);
  ok(Number(process.versions.node.split('.')[0]) >= 18, `Node.js ${process.versions.node} (18 or newer)`);
  const chrome = process.platform === 'win32' ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).map(p => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/opt/google/chrome/chrome'];
  ok(chrome.some(p => fs.existsSync(p)), 'Google Chrome');
  const [command, args] = playwrightCommand();
  ok(true, `Playwright MCP: ${args.some(a => /npx|^-y$/.test(a)) || command === 'npx' ? 'downloaded by npx on first use' : 'installed'}`);
  try {
    const p = new Policy();
    ok(true, `Settings ${fs.existsSync(configFile()) ? configFile() : '(defaults)'}; sites: ${p.rules && p.hosts.join(', ')}`);
  } catch (e) { ok(false, `Settings: ${e.message}`); }
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.accessSync(dataDir(), fs.constants.W_OK);
    ok(true, `Can write to ${dataDir()}`);
  } catch (e) { ok(false, e.message); }
  if (verbose) automationReport(ok);
}

/** Says whether things are set, never what they are set to. */
function automationReport(ok) {
  const { Policy, automation } = require('./policy.cjs');
  let a;
  try { const p = new Policy(); a = automation(p.rules, p.env); } catch { return; } // doctor has already said why
  const set = value => (value ? 'set' : 'not set');
  say(`\nautomationMode: ${a.on}`);
  try {
    require('./captcha.cjs').loadStealth();
    ok(true, 'Stealth launcher: loaded');
    const chromium = require('playwright').chromium.executablePath();
    ok(fs.existsSync(chromium), `Chromium for it${fs.existsSync(chromium) ? '' : ': run "npx playwright@1.65.2 install chromium"'}`);
  } catch (e) { ok(false, `Stealth launcher: ${e.code === 'MODULE_NOT_FOUND' ? require('./captcha.cjs').MISSING : `not loaded (${e.message.split('\n')[0]})`}`); }
  say(`CAPTCHA provider: ${set(a.provider !== 'none')}`);
  say(`CAPTCHA API key: ${set(a.apiKey)}`);
  say(`CAPTCHA attempts a day: ${new Policy().rules.captchaDailyLimit}`);
  say(`Proxy: ${set(a.proxy)}`);
  say(`headless: ${a.headless === 'false' ? 'false' : `${a.headless}. There is no window, so you cannot take over. "agentic-human config set headless false" shows one`}`);
}

const SETTABLE = ['automationMode', 'captchaProvider', 'captchaApiKey', 'captchaDailyLimit', 'headless'];
function config([what, key, value]) {
  if (what !== 'set' || !SETTABLE.includes(key) || value === undefined) throw new Error(`Use: config set <${SETTABLE.join(' | ')}> <value>`);
  if (key === 'automationMode' && !['true', 'false'].includes(value)) throw new Error('automationMode must be true or false');
  const { Policy } = require('./policy.cjs');
  new Policy().set(key, key === 'automationMode' ? value === 'true' : key === 'captchaDailyLimit' ? Number(value || NaN) : value);
  say(`${key}: ${key === 'captchaApiKey' ? (value ? 'set (hidden)' : 'not set') : value}`);
  if (key === 'automationMode' || key === 'headless') say('Restart your client, so that the browser starts this way.');
}

function site(host, o) {
  if (!host || !/^(\*\.)?[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/i.test(host)) throw new Error('Give a host name such as example.org or *.example.org');
  const { Policy } = require('./policy.cjs');
  const access = o.deny ? 'deny' : o.read ? 'read' : 'write';
  new Policy().remember(host.toLowerCase(), 'access', access);
  say(`${host}: ${{ deny: 'blocked', read: 'reading only', write: 'allowed. Risky actions still ask' }[access]}. No restart needed.`);
}

function log([what = 'show', name], o) {
  const { readLog, verifyLog } = require('./journal.cjs');
  const { toHtml, toSvg } = require('./report.cjs');
  const folder = path.join(dataDir(), 'log');
  const file = name || (fs.existsSync(folder) && fs.readdirSync(folder).filter(f => f.endsWith('.jsonl')).sort().map(f => path.join(folder, f)).at(-1));
  if (!file) return say('There is no log yet.');
  if (what === 'show') return readLog(file).forEach(({ event: { at, type, label = '', host = '', status = '', reason = '', attempt: a = {} } }) => say([at.slice(11, 19), type.padEnd(17), label, host, status, reason, a.type, a.provider, a.result, a.reason].filter(Boolean).join('  ')));
  if (what === 'head') return say(`${verifyLog(file).head}  ${file}\nKeep this somewhere else. Later: agentic-human log verify "${file}" --head <hash>`);
  if (what === 'verify') {
    const r = verifyLog(file, typeof o.head === 'string' ? o.head : undefined);
    say(r.ok ? `Unbroken: ${r.events} events.${o.head ? '' : ' Without a hash kept elsewhere, a complete rewrite would not show.'}` : r.brokenAt === undefined ? 'The log does not match that hash.' : `Changed at event ${r.brokenAt}.`);
    process.exitCode = r.ok ? 0 : 1;
    return undefined;
  }
  if (what !== 'html' && what !== 'clip') throw new Error(`Unknown: log ${what}`);
  const out = o.out || `agent-run.${what === 'html' ? 'html' : 'svg'}`;
  fs.writeFileSync(out, what === 'html' ? toHtml(file) : toSvg(file));
  return say(`Written: ${path.resolve(out)}\nRead it before you share it: it holds what was typed and sent.`);
}

/** A proxy with nobody at the other end, for routines. */
async function ownProxy() {
  const { PassThrough } = require('stream');
  const { Proxy } = require('./proxy.cjs');
  const input = new PassThrough(), output = new PassThrough();
  const proxy = new Proxy({ dir: dataDir(), input, output });
  await proxy.start();
  const ready = new Promise(r => output.once('data', r));
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agentic-human', version: '1' } } })}\n`);
  await ready;
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return proxy;
}

async function routine([what = 'list', name], o) {
  const r = require('./routines.cjs'), dir = dataDir();
  if (what === 'list') return say(Object.entries(r.list(dir)).map(([n, x]) => `${n}: ${x.recipe ? `recipe "${x.recipe}"` : `"${x.task}" with ${x.agent}`} at ${x.at} on ${x.days.join(',')}`).join('\n') || 'No routines.');
  if (what === 'remove') { r.remove(dir, name); return say(`Removed ${name}.`); }
  if (what === 'add') {
    if (o.recipe && !require('./recipe.cjs').listRecipes(dir).includes(o.recipe)) throw new Error(`There is no recipe "${o.recipe}"`);
    r.add(dir, name, { recipe: o.recipe, task: o.task, agent: o.agent, at: o.at, days: o.days, values: o.values && JSON.parse(o.values) });
    return say(`Added. It runs while "agentic-human routine run" is open.`);
  }
  if (what !== 'run') throw new Error(`Unknown: routine ${what}`);
  say('Waiting for routines. Ctrl+C to end.');
  const { runRecipe } = require('./recipe.cjs');
  for (;;) {
    const done = await r.tick(dir, async x => {
      if (x.task) return r.runAgent(x);
      const proxy = await ownProxy();
      try { return await runRecipe({ dir, name: x.recipe, values: x.values, call: c => proxy.call(c) }); } finally { proxy.server.stdin.end(); }
    });
    done.forEach(d => say(`${new Date().toLocaleTimeString()} ${d.name}: ${d.result}`));
    await new Promise(ok => setTimeout(ok, 20_000));
  }
}

async function main([command, ...rest]) {
  const o = options(rest);
  switch (command) {
    case 'mcp': {
      const { Proxy } = require('./proxy.cjs');
      const proxy = new Proxy({ dir: dataDir(), args: rest });
      proxy.onClose = code => process.exit(code);
      return proxy.start();
    }
    case 'init': return init(o._[0] || (typeof o.write === 'string' ? o.write : undefined), !!o.write);
    case 'doctor': return doctor(o);
    case 'config': return config(o._);
    case 'site': return site(o._[0] || [o.read, o.deny].find(x => typeof x === 'string'), o);
    case 'log': return log(o._, o);
    case 'recipe': {
      const { listRecipes, toPlaywright, fileOf } = require('./recipe.cjs');
      return say(o._[0] === 'test' ? toPlaywright(JSON.parse(fs.readFileSync(fileOf(dataDir(), o._[1]), 'utf8'))) : listRecipes(dataDir()).join('\n') || 'No recipes.');
    }
    case 'routine': return routine(o._, o);
    case 'outreach': {
      const { Outreach } = require('./outreach.cjs');
      if (!o._[0] || typeof o.list !== 'string' || typeof o.template !== 'string') throw new Error('Use: outreach <name> --list people.csv --template message.txt');
      const r = Outreach.create({ dir: dataDir(), name: o._[0], csv: fs.readFileSync(o.list, 'utf8'), template: fs.readFileSync(o.template, 'utf8').trim() });
      return say(`${r.people} people, known by "${r.id}".${r.dropped ? ` ${r.dropped} repeated or empty rows left out.` : ''}\nNow ask your agent to work through the campaign "${o._[0]}". You approve every message.`);
    }
    case 'practice': return require('../practice/server.cjs').start(Number(o._[0]) || 4180).then(({ url }) => say(`Practice pages: ${url}\nCtrl+C to end.`));
    case 'help': case '--help': case undefined: return say(HELP);
    default: throw new Error(`Unknown command "${command}". See: agentic-human help`);
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
module.exports = { main, CLIENTS };
