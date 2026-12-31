'use strict';
// Runs at set times: a saved recipe, without a model, or a task for the user's own agent
// program. Browser actions go through the same gate, so anything risky still waits for the user.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const fileOf = dir => path.join(dir, 'routines.json');
const list = dir => (fs.existsSync(fileOf(dir)) ? JSON.parse(fs.readFileSync(fileOf(dir), 'utf8')) : {});
function save(dir, routines) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fileOf(dir), `${JSON.stringify(routines, null, 2)}\n`);
}
function add(dir, name, { recipe, task, agent, at, days, values }) {
  if (!name) throw new Error('Give the routine a name');
  if (!recipe === !(task && agent)) throw new Error('Give either --recipe, or both --task and --agent');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at || '')) throw new Error('Give a time such as --at 09:00');
  const on = days ? days.toLowerCase().split(',') : DAYS;
  if (!on.every(d => DAYS.includes(d))) throw new Error(`Days are ${DAYS.join(', ')}`);
  save(dir, { ...list(dir), [name]: { ...(recipe ? { recipe, values: values || {} } : { task, agent }), at, days: on, last: null } });
}
function remove(dir, name) {
  const { [name]: gone, ...rest } = list(dir);
  if (!gone) throw new Error(`There is no routine "${name}"`);
  save(dir, rest);
}

/** Routines due now. One that was missed by more than an hour waits for its next day. */
function due(routines, now) {
  const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  return Object.entries(routines).filter(([, r]) => {
    const [h, m] = r.at.split(':').map(Number);
    const late = now.getHours() * 60 + now.getMinutes() - (h * 60 + m);
    return r.days.includes(DAYS[now.getDay()]) && r.last !== day && late >= 0 && late < 60;
  }).map(([name, r]) => ({ name, ...r, day }));
}

/**
 * Gives the task to the agent program on its standard input, never inside the command line.
 * "agent" is a command the user wrote, such as "claude -p". It needs agentic-human set up as its MCP server.
 */
function runAgent({ task, agent }, { minutes = 30 } = {}) {
  return new Promise(resolve => {
    const child = spawn(agent, { shell: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: minutes * 60_000 });
    let out = '';
    child.stdout.on('data', d => { out = (out + d).slice(-20_000); });
    child.stdin.on('error', () => {});
    child.on('error', e => resolve(`Stopped: ${e.message}`));
    child.on('close', code => resolve(code === 0 ? out.trim() || 'Done.' : `Stopped: the agent ended with ${code === null ? 'a time limit' : `code ${code}`}. ${out.trim().slice(-600)}`));
    child.stdin.end(task);
  });
}

async function tick(dir, run, now = new Date()) {
  const done = [];
  for (const r of due(list(dir), now)) {
    const all = list(dir);
    all[r.name].last = r.day; // before it runs: a crash must not repeat it
    save(dir, all);
    done.push({ name: r.name, result: await run(r).catch(e => `Stopped: ${e.message}`) });
  }
  return done;
}

module.exports = { add, remove, list, due, tick, runAgent };
