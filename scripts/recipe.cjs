'use strict';
// Repeats steps that worked once, without a model. Steps are found again by role
// and name, never by an old reference. If a step no longer fits, it stops there.
const fs = require('fs');
const path = require('path');
const { SECRET } = require('./requests.cjs');

const KEEP = new Set(['browser_navigate', 'browser_click', 'browser_type', 'browser_fill_form', 'browser_select_option', 'browser_press_key', 'browser_check', 'browser_uncheck']);
const folder = dir => path.join(dir, 'recipes');
const safeName = name => {
  if (!/^[\w -]{1,60}$/.test(String(name || ''))) throw new Error('A recipe name uses letters, numbers, spaces, - and _ only');
  return name;
};
const fileOf = (dir, name) => path.join(folder(dir), `${safeName(name)}.json`);
const listRecipes = dir => { try { return fs.readdirSync(folder(dir)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)); } catch { return []; } };

class Recorder {
  constructor({ dir }) { this.dir = dir; this.steps = null; }
  start(name) { this.steps = []; this.name = name; }
  cancel() { this.steps = null; }
  note(tool, input) { if (this.steps && KEEP.has(tool)) this.steps.push({ tool, input }); }
  save(name = this.name) {
    if (!this.steps?.length) throw new Error('Nothing was recorded');
    const variables = {};
    // Typed values become variables, so that the recipe can run with new ones.
    const lift = (label, value) => {
      const key = String(label || 'value').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '') || 'value';
      let unique = key;
      for (let i = 2; unique in variables && variables[unique] !== value; i++) unique = `${key}_${i}`;
      variables[unique] = SECRET.test(key) ? '' : value;
      return `{{${unique}}}`;
    };
    const steps = this.steps.map(({ tool, input }) => {
      const { target, ref, ...rest } = input;
      if (tool === 'browser_type') return { tool, input: { ...rest, text: lift(input.element, input.text) } };
      if (tool === 'browser_fill_form') return { tool, input: { fields: input.fields.map(({ target: _, ref: __, ...f }) => ({ ...f, value: f.type === 'textbox' ? lift(f.name, f.value) : f.value })) } };
      return { tool, input: rest };
    });
    const file = fileOf(this.dir, name);
    fs.mkdirSync(folder(this.dir), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ name, variables, steps }, null, 2)}\n`);
    this.steps = null;
    return file;
  }
}

const words = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** The reference of the one element with this name in a snapshot, or an error that says why not. */
function locate(snapshot, label) {
  const wanted = words(label).replace(/\s+(?:button|link|field|textbox|text box|checkbox|input)$/, '');
  const all = [...snapshot.matchAll(/^\s*- ([\w-]+)(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([\w-]+)\]/gm)].map(([, role, name, ref]) => ({ role, name: words(name), ref }));
  const hits = all.filter(e => e.name && (e.name === wanted || e.name === words(label)));
  if (hits.length === 1) return hits[0].ref;
  throw new Error(hits.length ? `${hits.length} elements are called "${label}"` : `nothing on the page is called "${label}"`);
}

async function runRecipe({ dir, name, values = {}, call }) {
  const { variables, steps } = JSON.parse(fs.readFileSync(fileOf(dir, name), 'utf8'));
  const known = { ...variables, ...values };
  const unknown = Object.keys(values).filter(k => !(k in variables));
  if (unknown.length) throw new Error(`This recipe has no variable ${unknown.join(', ')}. It has: ${Object.keys(variables).join(', ') || 'none'}`);
  const fill = s => String(s).replace(/\{\{([^}]+)\}\}/g, (_, k) => {
    if (!known[k]) throw new Error(`Give a value for "${k}"`);
    return known[k];
  });
  const snapshot = async () => (await call({ name: 'browser_snapshot', arguments: {} })).content.map(c => c.text || '').join('\n');
  for (const [i, { tool, input }] of steps.entries()) {
    const at = `step ${i + 1} of ${steps.length} (${tool.replace('browser_', '')} ${input.element || input.url || input.key || ''})`;
    let args = { ...input };
    try {
      if (args.text !== undefined) args.text = fill(args.text);
      if (tool === 'browser_fill_form') {
        const page = await snapshot();
        args = { fields: args.fields.map(f => ({ ...f, value: fill(f.value), target: locate(page, f.name) })) };
      } else if (args.element) args.target = locate(await snapshot(), args.element);
    } catch (e) {
      return `Stopped at ${at}: ${e.message}. Steps before it were done. Go on from here yourself.`;
    }
    const result = await call({ name: tool, arguments: args });
    if (result.isError) return `Stopped at ${at}: ${result.content.map(c => c.text || '').join(' ').slice(0, 600)}`;
  }
  return `Done: all ${steps.length} steps of "${name}". Check the page to see the result.`;
}

/** The same steps as a Playwright test. */
function toPlaywright({ name, variables, steps }) {
  const q = s => JSON.stringify(s);
  const value = s => `\`${String(s).replace(/[`\\$]/g, '\\$&').replace(/\{\{([^}]+)\}\}/g, (_, k) => `\${values[${q(k)}]}`)}\``;
  const lines = steps.flatMap(({ tool, input }) => {
    const byName = role => `page.getByRole(${q(role)}, { name: ${q(input.element)}, exact: true })`;
    switch (tool) {
      case 'browser_navigate': return [`await page.goto(${q(input.url)});`];
      case 'browser_click': return [`await page.getByRole('button', { name: ${q(input.element)} }).or(page.getByRole('link', { name: ${q(input.element)} })).first().click();`];
      case 'browser_type': return [`await page.getByLabel(${q(input.element)}).fill(${value(input.text)});`, ...(input.submit ? [`await page.keyboard.press('Enter');`] : [])];
      case 'browser_fill_form': return input.fields.map(f => (f.type === 'textbox' ? `await page.getByLabel(${q(f.name)}).fill(${value(f.value)});`
        : f.type === 'combobox' ? `await page.getByLabel(${q(f.name)}).selectOption({ label: ${q(f.value)} });` : `await page.getByLabel(${q(f.name)}).setChecked(${f.value === 'true'});`));
      case 'browser_select_option': return [`await ${byName('combobox')}.selectOption(${q(input.values)});`];
      case 'browser_press_key': return [`await page.keyboard.press(${q(input.key)});`];
      case 'browser_check': return [`await ${byName('checkbox')}.check();`];
      case 'browser_uncheck': return [`await ${byName('checkbox')}.uncheck();`];
      default: return [];
    }
  });
  return `import { test, expect } from '@playwright/test';\n\nconst values = ${JSON.stringify(variables, null, 2)};\n\ntest(${q(name)}, async ({ page }) => {\n${lines.map(l => `  ${l}`).join('\n')}\n  // Add what should be true now, for example:\n  // await expect(page.getByText('Thank you')).toBeVisible();\n});\n`;
}

module.exports = { Recorder, runRecipe, listRecipes, locate, toPlaywright, fileOf };
