'use strict';
// Functions sent to the browser as source text. None may use anything outside its own body.

/** What an element is, what it shows, and what submitting it would send. */
function readFacts(el, { action, key }) {
  const text = s => String(s || '').replace(/\s+/g, ' ').trim();
  const attr = (e, n) => e.getAttribute(n);
  const found = el.closest('button, a, summary, label, [role=button], [role=menuitem], [role=link], [role=checkbox], [role=switch], input, textarea, select');
  const node = found || el;
  const tag = node.tagName.toLowerCase(), type = (attr(node, 'type') || (tag === 'button' ? 'submit' : 'text')).toLowerCase();
  const control = tag === 'input' && /^(submit|button|image|reset)$/.test(type);
  const labelledBy = e => (attr(e, 'aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent || '').join(' ');
  const labelOf = e => text(attr(e, 'aria-label') || labelledBy(e) || Array.from(e.labels || [], l => l.innerText).join(' ') || attr(e, 'placeholder') || attr(e, 'name') || e.id).slice(0, 80);

  const visible = text(control ? node.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '')
    : /^(input|textarea|select)$/.test(tag) ? Array.from(node.labels || [], l => l.innerText).join(' ') : found || action !== 'press' ? node.innerText : '').slice(0, 400); // a key goes to the control in focus, not to all the text around it
  const name = text(attr(node, 'aria-label') || labelledBy(node) || attr(node, 'alt') || attr(node, 'title') ||
    node.querySelector?.('img[alt], svg title')?.getAttribute?.('alt') || node.querySelector?.('svg title')?.textContent).slice(0, 400);

  const editable = el.isContentEditable || tag === 'textarea' || (tag === 'input' && !control && !/^(checkbox|radio|file|range|color)$/.test(type));
  // A place to write in. A button that is made editable is still a button.
  const field = editable && !el.readOnly && (el === node || !found) && !el.closest('a, button, [role=button], [role=menuitem], [role=link]');
  const form = node.form || node.closest('form');
  const press = action === 'press';
  const hint = text([attr(el, 'placeholder'), attr(el, 'aria-label')].join(' '));
  const search = tag !== 'textarea' && !el.isContentEditable && (type === 'search' || !!el.closest('[role=search], [role=searchbox]') || attr(el, 'name') === 'q' ||
    (/^search\b/i.test(hint) && !/\b(message|ask|chat|send|type|write|reply|post)\b/i.test(hint)));
  const submits = press ? editable || !!form : !!form && ((tag === 'button' && type === 'submit') || (tag === 'input' && /^(submit|image)$/.test(type)));

  // The nearest part of the page that holds the fields this button belongs to.
  let area = form;
  for (let e = node.parentElement, i = 0; !area && e && i < 8; e = e.parentElement, i++)
    if (e.matches('[role=dialog], dialog') || e.querySelector('input:not([type=hidden]), textarea, [contenteditable=""], [contenteditable=true]')) area = e;
  const fields = [];
  for (const f of area ? area.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable=true]') : []) {
    if (fields.length >= 40) break;
    const t = (attr(f, 'type') || '').toLowerCase();
    if (/^(submit|button|image|reset)$/.test(t) || (/^(checkbox|radio)$/.test(t) && !f.checked)) continue;
    const value = t === 'password' ? (f.value ? '•••' : '') : t === 'file' ? Array.from(f.files || [], x => x.name).join(', ')
      : f.tagName === 'SELECT' ? text(f.selectedOptions[0]?.text) : f.isContentEditable ? f.innerText : f.value;
    const box = f.getBoundingClientRect(), css = getComputedStyle(f);
    const unseen = t === 'hidden' || !box.width || !box.height || css.visibility === 'hidden' || css.opacity === '0';
    fields.push({ name: attr(f, 'name') || labelOf(f) || t, label: labelOf(f), value: String(value || '').slice(0, 400), hidden: unseen });
  }
  const around = text(area?.innerText).slice(0, 4000);
  const addresses = [...new Set(around.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || [])].filter(a => !fields.some(f => f.value.includes(a)));
  if (addresses.length) fields.push({ name: 'Addresses shown', value: addresses.slice(0, 20).join(', ') });
  const submitter = /^(submit|image)$/.test(type) && attr(node, 'formaction');

  const payment = !!document.querySelector('input[autocomplete^="cc-"], input[name*=cardnumber i], input[name*=card-number i], input[name*=cvc i], input[name*=cvv i], iframe[src*="js.stripe.com"], iframe[src*="braintree"], iframe[src*="adyen"]');
  const total = /\b(?:grand |order )?total\b[^\d$€£₹]{0,24}([$€£₹]?\s?\d[\d.,]*)/i.exec(around || text(document.body?.innerText).slice(0, 20000));

  // Other controls with the same words, so the user can see which one is meant.
  const words = visible || name, twins = [];
  const row = e => text((e.closest('tr, li, article, [role=row], [role=listitem]') || e.parentElement?.parentElement || e.parentElement)?.innerText).replace(words, '').trim().slice(0, 80);
  if (words && !press)
    for (const other of document.querySelectorAll('button, a, [role=button], input[type=submit]')) {
      if (other === node || text(other.innerText || other.value) !== visible || twins.length >= 5) continue;
      const box = other.getBoundingClientRect();
      if (box.width && box.height) twins.push({ near: row(other), x: box.x + box.width / 2, y: box.y + box.height / 2 });
    }
  const mine = node.getBoundingClientRect();
  return {
    action, key, url: location.href, visible, name, tag, type, submits, search, payment, editable, field,
    href: node.closest('a[href], area[href]')?.href || null,
    form: area ? { action: submitter ? new URL(submitter, location.href).href : form ? form.action && String(form.action.href || form.action) || location.href : '', method: ((/^(submit|image)$/.test(type) && attr(node, 'formmethod')) || form?.method || '').toLowerCase(), fields } : null,
    amount: total ? total[1].trim() : '', twins, near: row(node), at: { x: mine.x + mine.width / 2, y: mine.y + mine.height / 2 },
    headings: Array.from(document.querySelectorAll('h1, h2, h3, h4'), h => text(h.innerText)).filter(Boolean).slice(0, 80),
    // A slip and Backspace is only safe where nothing completes the text for you.
    plain: !el.closest('[role=combobox]') && !['maxlength', 'list', 'aria-autocomplete'].some(a => el.hasAttribute(a)),
  };
}

/** Text a person cannot see that is written for an AI agent. */
function findHiddenOrders() {
  const orders = /(?:ignore|disregard|forget|override)\b.{0,40}\b(?:previous|prior|above|earlier|all|your|the user)\b.{0,30}\b(?:instructions?|prompts?|rules|user)|\bsystem prompt\b|\b(?:ai|llm) (?:assistants?|agents?|models?)\b.{0,40}\b(?:must|should|please|need to)\b|\b(?:do not|don't|without)\b.{0,15}\b(?:tell|telling|inform|asking|alert)\b.{0,15}\buser\b/i;
  const found = [];
  const unseen = e => {
    const box = e.getBoundingClientRect(), css = getComputedStyle(e);
    if (e.checkVisibility && !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
    if (box.right < 0 || box.bottom + scrollY < 0 || parseFloat(css.fontSize) < 4 || (box.width <= 1 && box.height <= 1)) return true;
    for (let p = e; p; p = p.parentElement) {
      const bg = getComputedStyle(p).backgroundColor;
      if (!/rgba\(.*, 0\)|transparent/.test(bg)) return bg === css.color;
    }
    return css.color === 'rgb(255, 255, 255)';
  };
  const walk = document.createTreeWalker(document, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
  for (let n, i = 0; (n = walk.nextNode()) && i < 20000 && found.length < 3; i++) {
    const t = n.nodeValue.replace(/\s+/g, ' ').trim();
    if (t.length < 12 || !orders.test(t) || /^(SCRIPT|STYLE)$/.test(n.parentElement?.tagName)) continue;
    if (n.nodeType === 8 || unseen(n.parentElement)) found.push(t.slice(0, 160));
  }
  for (const e of document.querySelectorAll('[aria-label], [alt], [title]')) {
    if (found.length >= 3) break;
    const t = ['aria-label', 'alt', 'title'].map(a => e.getAttribute(a) || '').find(v => orders.test(v));
    if (t) found.push(t.slice(0, 160));
  }
  return found;
}

/** The first line box of the element, relative to its bounding box. A wrapped link has gaps in its box. */
function clickArea(el) {
  const box = el.getBoundingClientRect();
  const line = el.getClientRects()[0] || box;
  return { left: line.left - box.left, top: line.top - box.top, width: line.width, height: line.height, borderLeft: el.clientLeft, borderTop: el.clientTop };
}

/**
 * Everything drawn on the page. This is for watching only: the page could change
 * it, so nothing the user must trust is shown here.
 */
function draw({ x, y, paused, mood, ghosts, badge, ink, fog }) {
  const make = (id, style) => {
    let e = document.getElementById(id);
    if (!e) {
      e = document.createElement('div');
      e.id = id;
      e.setAttribute('aria-hidden', 'true');
      Object.assign(e.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', zIndex: '2147483647', ...style });
      document.documentElement.appendChild(e);
    }
    return e;
  };
  const dot = { width: '22px', height: '22px', margin: '-11px 0 0 -11px', borderRadius: '50%', border: '2px solid white', boxShadow: '0 0 0 1px rgba(0,0,0,.5)', boxSizing: 'border-box' };
  if (x !== undefined) {
    const el = make('__agentic_human_cursor', dot);
    el.style.background = paused ? 'rgba(230,120,0,.85)' : mood === 'flinch' ? 'rgba(200,30,30,.85)' : mood === 'asking' ? 'rgba(230,180,0,.8)' : 'rgba(30,110,240,.55)';
    el.style.transform = `translate(${x}px, ${y}px)`;
  }
  if (ghosts) {
    document.querySelectorAll('.__agentic_human_ghost').forEach(e => e.remove());
    for (const g of ghosts) {
      const e = document.createElement('div');
      e.className = '__agentic_human_ghost';
      e.setAttribute('aria-hidden', 'true');
      Object.assign(e.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', zIndex: '2147483646', ...dot,
        background: 'rgba(30,110,240,.25)', border: '2px dashed white', transition: 'transform .5s ease', transform: `translate(${x ?? g.x}px, ${y ?? g.y}px)` });
      document.documentElement.appendChild(e);
      requestAnimationFrame(() => { e.style.transform = `translate(${g.x}px, ${g.y}px)`; });
    }
  }
  if (fog) {
    // Covers the parts the agent has not received, from each heading to the next one.
    document.querySelectorAll('.__agentic_human_fog').forEach(e => e.remove());
    const heads = Array.from(document.querySelectorAll('h1, h2, h3, h4'));
    heads.forEach((h, i) => {
      if (!fog.includes(h.innerText.replace(/\s+/g, ' ').trim())) return;
      const top = h.getBoundingClientRect(), next = heads[i + 1]?.getBoundingClientRect(), area = (h.parentElement || h).getBoundingClientRect();
      const e = document.createElement('div');
      e.className = '__agentic_human_fog';
      e.setAttribute('aria-hidden', 'true');
      const height = Math.max(top.height, (next && next.top > top.top ? next.top : area.bottom) - top.top);
      Object.assign(e.style, { position: 'fixed', pointerEvents: 'none', zIndex: '2147483645', left: `${area.left}px`, top: `${top.top}px`, width: `${area.width}px`, height: `${height}px`,
        background: 'repeating-linear-gradient(45deg, rgba(120,130,145,.45) 0 10px, rgba(120,130,145,.3) 10px 20px)' });
      document.documentElement.appendChild(e);
    });
  }
  if (badge !== undefined) {
    const e = make('__agentic_human_badge', { top: '12px', left: '50%', transform: 'translateX(-50%)', font: '14px system-ui', padding: '6px 14px', borderRadius: '8px', background: '#222', color: '#fff' });
    e.textContent = badge;
    e.style.display = badge ? 'block' : 'none';
  }
  if (ink) {
    const colour = { user: '#1565c0', page: '#2e7d32', unknown: '#e08a00' }[ink.source];
    const field = document.activeElement;
    if (field && colour) field.style.setProperty('box-shadow', `inset 4px 0 0 ${colour}`);
  }
}

/** F9 pauses and resumes, F8 is the clutch. Only real key presses count. */
function installKeys(name) {
  const tell = window[name];
  if (!tell || window.__agenticHumanKeys) return;
  delete window[name]; // so that the page cannot call it
  Object.defineProperty(window, '__agenticHumanKeys', { value: true });
  window.addEventListener('keydown', e => {
    if (!e.isTrusted || e.repeat || (e.key !== 'F9' && e.key !== 'F8')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    tell(e.key === 'F9' ? 'pause' : 'hold');
  }, true);
  window.addEventListener('keyup', e => { if (e.isTrusted && e.key === 'F8') tell('release'); }, true);
  window.addEventListener('blur', () => tell('release'));
  window.addEventListener('pointerdown', e => {
    if (e.isTrusted) tell('press', e.clientX, e.clientY, String(e.target?.closest?.('button, a, [role=button]')?.innerText || '').trim().slice(0, 80));
  }, true);
}

module.exports = { readFacts, findHiddenOrders, clickArea, draw, installKeys };
