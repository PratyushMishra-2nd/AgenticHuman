'use strict';
// Runs saved recipes at set times, without a model. Everything a recipe does goes
// through the same gate, so anything risky still waits for the user.
const fs = require('fs');
const path = require('path');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const fileOf = dir => path.join(dir, 'routines.json');
const list = dir => (fs.existsSync(fileOf(dir)) ? JSON.parse(fs.readFileSync(fileOf(dir), 'utf8')) : {});
function save(dir, routines) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fileOf(dir), `${JSON.stringify(routines, null, 2)}\n`);
}
function add(dir, name, { recipe, at, days, values }) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at || '')) throw new Error('Give a time such as --at 09:00');
  const on = days ? days.toLowerCase().split(',') : DAYS;
  if (!on.every(d => DAYS.includes(d))) throw new Error(`Days are ${DAYS.join(', ')}`);
  save(dir, { ...list(dir), [name]: { recipe, at, days: on, values: values || {}, last: null } });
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

module.exports = { add, remove, list, due, tick };
