'use strict';
// Turns a log into something to read or share: a page with the timeline, or a
// small animated picture of the run. The picture holds labels and positions only.
const fs = require('fs');
const { readLog, verifyLog } = require('./journal.cjs');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TITLES = {
  did: 'Did', approved: 'Approved', declined: 'You said no', refused: 'Refused', sent: 'Sent', 'held-back': 'Held back', receipt: 'Receipt',
  paused: 'Paused', resumed: 'Resumed', stopped: 'Stopped', takeover: 'Your turn', 'handed-back': 'Handed back', contract: 'Permission for a task',
  rehearsal: 'Rehearsal', rehearsed: 'Rehearsed', 'rehearsed-request': 'Would send', plan: 'Plan reviewed', tool: 'Tool',
  captcha: 'CAPTCHA attempt', 'captcha-fallback': 'CAPTCHA left to you',
};

function toHtml(file) {
  const check = verifyLog(file), events = readLog(file).map(l => l.event);
  const rows = events.map(e => {
    const fields = (e.fields || []).map(f => `<div><b>${esc(f.label || f.name)}</b> ${esc(f.value)}</div>`).join('');
    const shots = (e.shots || []).filter(s => fs.existsSync(s)).map(s => `<img alt="" src="data:image/jpeg;base64,${fs.readFileSync(s).toString('base64')}">`).join('');
    const main = [e.label && `"${esc(e.label)}"`, e.host && `on ${esc(e.host)}`, e.method && `${esc(e.method)} ${esc(e.path)}`, e.status && `<b>${esc(e.status)}</b>`,
      e.by && `by ${esc(e.by)}`, e.attempt && esc([e.attempt.type, e.attempt.provider, e.attempt.result, e.attempt.reason].filter(Boolean).join(', ')), esc(e.reason || e.note || e.message || e.goal || '')].filter(Boolean).join(' ');
    return `<li class="${esc(e.type)}"><time>${esc(e.at.slice(11, 19))}</time><div><strong>${esc(TITLES[e.type] || e.type)}</strong> ${main}${fields}${shots}</div></li>`;
  }).join('\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Agent run</title><style>
:root{color-scheme:light dark}body{font:15px/1.5 system-ui;max-width:52rem;margin:2rem auto;padding:0 1rem}ul{list-style:none;padding:0}
li{display:flex;gap:1rem;padding:.5rem 0;border-top:1px solid #8884}time{opacity:.6;font-variant-numeric:tabular-nums}img{max-width:48%;margin:.5rem 1% 0 0;border:1px solid #8884}
.refused strong,.declined strong,.held-back strong,.stopped strong{color:#c62828}.sent strong,.receipt strong{color:#1565c0}</style>
<h1>Agent run</h1><p>${esc(events[0]?.at.slice(0, 10))}, ${events.length} events. ${check.ok ? `The log is unbroken. Last hash: <code>${check.head.slice(0, 16)}</code>` : `<b>The log was changed at event ${check.brokenAt}.</b>`}</p><ul>
${rows}</ul></html>\n`;
}

function toSvg(file, { width = 800, height = 500 } = {}) {
  const steps = readLog(file).map(l => l.event).filter(e => e.type === 'did' && e.where);
  if (!steps.length) throw new Error('This log has no pointer actions');
  const scale = Math.min(width / Math.max(width, ...steps.map(s => s.where.x + 40)), (height - 60) / Math.max(height - 60, ...steps.map(s => s.where.y + 40)));
  const at = s => ({ x: Math.max(10, s.where.x * scale), y: 20 + Math.max(10, s.where.y * scale) });
  const each = 1.6, total = steps.length * each + 1, f = n => Number(n.toFixed(4));
  const times = [0], points = [{ x: 40, y: 60 }];
  steps.forEach((s, i) => { const t = i * each; times.push(f((t + 0.9) / total), f((t + each) / total)); points.push(at(s), at(s)); });
  times.push(1);
  points.push(points.at(-1));
  const path = axis => points.map(p => f(p[axis])).join(';');
  const show = (from, to) => `<animate attributeName="opacity" dur="${total}s" repeatCount="indefinite" calcMode="discrete" keyTimes="0;${f(from / total)};${f(Math.min(to / total, 0.9999))}" values="0;1;0"/>`;
  const ease = `calcMode="spline" keySplines="${times.slice(1).map(() => '.4 0 .2 1').join(';')}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="system-ui,sans-serif" role="img" aria-label="Agent run with ${steps.length} steps">
<rect width="${width}" height="${height}" rx="10" fill="#f6f7f9"/><rect width="${width}" height="20" rx="10" fill="#d9dce1"/>
${steps.map((s, i) => { const p = at(s), w = Math.min(260, 24 + s.label.length * 8);
    return `<g><rect x="${f(p.x - w / 2)}" y="${f(p.y - 15)}" width="${w}" height="30" rx="6" fill="#fff" stroke="${s.approved ? '#1565c0' : '#9aa1ab'}"/><text x="${f(p.x)}" y="${f(p.y + 5)}" text-anchor="middle" font-size="14" fill="#222">${esc(s.label.slice(0, 30))}</text></g>
<text x="20" y="${height - 18}" font-size="16" fill="#222" opacity="0">${i + 1}. ${esc(s.label.slice(0, 50))} on ${esc(s.host)}${s.approved ? ', approved' : ''}${show(i * each, (i + 1) * each)}</text>`; }).join('\n')}
<circle r="11" fill="#1e6ef0" fill-opacity=".6" stroke="#fff" stroke-width="2"><animate attributeName="cx" dur="${total}s" repeatCount="indefinite" keyTimes="${times.join(';')}" values="${path('x')}" ${ease}/><animate attributeName="cy" dur="${total}s" repeatCount="indefinite" keyTimes="${times.join(';')}" values="${path('y')}" ${ease}/></circle></svg>\n`;
}

module.exports = { toHtml, toSvg };
