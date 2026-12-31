'use strict';
// Drafts personal messages from a list. It never sends: the agent types each draft
// in the browser and the user approves each one there.
const fs = require('fs');
const path = require('path');

/** CSV with quoted fields. The first row holds the names. */
function parseCsv(text) {
  const rows = [[]];
  let field = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && !field) quoted = true;
    else if (c === ',' || c === '\n') {
      rows.at(-1).push(field.replace(/\r$/, ''));
      field = '';
      if (c === '\n') rows.push([]);
    } else field += c;
  }
  rows.at(-1).push(field);
  const [names, ...data] = rows.filter(r => r.some(f => f.trim()));
  return (data || []).map(r => Object.fromEntries(names.map((n, i) => [n.trim(), (r[i] || '').trim()])));
}

class Outreach {
  constructor({ dir, name }) {
    if (!/^[\w -]{1,60}$/.test(String(name || ''))) throw new Error('A campaign name uses letters, numbers, spaces, - and _ only');
    this.base = path.join(dir, 'outreach');
    this.file = path.join(this.base, `${name}.json`);
    this.optedOut = path.join(this.base, 'opted-out.json');
  }
  static create({ dir, name, csv, template, idColumn }) {
    const o = new Outreach({ dir, name });
    if (fs.existsSync(o.file)) throw new Error(`"${name}" exists already`);
    const people = parseCsv(csv), columns = Object.keys(people[0] || {});
    if (!people.length) throw new Error('The list is empty');
    const id = idColumn || columns.find(c => /e-?mail|profile|url|handle/i.test(c)) || columns[0];
    const missing = [...new Set([...template.matchAll(/\{\{([^}]+)\}\}/g)].map(m => m[1].trim()))].filter(c => !columns.includes(c));
    if (missing.length) throw new Error(`The list has no column ${missing.join(', ')}. It has: ${columns.join(', ')}`);
    const seen = new Set(), unique = people.filter(p => p[id] && !seen.has(p[id].toLowerCase()) && seen.add(p[id].toLowerCase()));
    fs.mkdirSync(o.base, { recursive: true });
    o.save({ id, template, people: unique.map(data => ({ data, state: 'open' })) });
    return { people: unique.length, dropped: people.length - unique.length, id };
  }
  save(c) { fs.writeFileSync(this.file, `${JSON.stringify(c, null, 2)}\n`); }
  handle(action) {
    if (!fs.existsSync(this.file)) throw new Error('There is no such campaign. The user creates one with "agentic-human outreach".');
    const c = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const out = fs.existsSync(this.optedOut) ? JSON.parse(fs.readFileSync(this.optedOut, 'utf8')) : [];
    const count = state => c.people.filter(p => p.state === state).length;
    const current = c.people.find(p => p.state === 'drafted');
    const close = state => {
      if (!current) throw new Error('Get a draft first');
      current.state = state;
      current.at = new Date().toISOString();
      this.save(c);
      return `${state}. ${count('open')} left.`;
    };
    switch (action) {
      case 'status': return { open: count('open'), sent: count('sent'), skipped: count('skipped'), waiting: current?.data[c.id] || null };
      case 'sent': return close('sent');
      case 'skip': return close('skipped');
      case 'opt_out':
        if (current) fs.writeFileSync(this.optedOut, JSON.stringify([...new Set([...out, current.data[c.id].toLowerCase()])]));
        return close('skipped');
      case 'next': {
        for (const p of c.people) if (p.state === 'open' && out.includes(p.data[c.id].toLowerCase())) p.state = 'skipped';
        const next = current || c.people.find(p => p.state === 'open');
        if (!next) { this.save(c); return 'Nobody is left on this list.'; }
        const empty = [];
        const message = c.template.replace(/\{\{([^}]+)\}\}/g, (_, k) => next.data[k.trim()] || (empty.push(k.trim()), ''));
        if (empty.length) { next.state = 'skipped'; this.save(c); return `Skipped ${next.data[c.id]}: no ${empty.join(', ')} for them. Ask for the next one.`; }
        next.state = 'drafted';
        this.save(c);
        return { to: next.data[c.id], message, left: count('open') };
      }
      default: throw new Error(`Unknown action ${action}`);
    }
  }
}

module.exports = { Outreach, parseCsv };
