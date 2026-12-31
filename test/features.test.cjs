'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const { makeGate, makePage, facts, form, tempDir } = require('./helpers.cjs');
const { parseBody, surprises, isWrite, forDisplay } = require('../scripts/requests.cjs');
const { Policy, validate } = require('../scripts/policy.cjs');
const { verifyLog } = require('../scripts/journal.cjs');
const { locate, toPlaywright, Recorder, runRecipe } = require('../scripts/recipe.cjs');
const { cardText } = require('../scripts/approver.cjs');
const urlencoded = o => parseBody(new URLSearchParams(o).toString(), 'application/x-www-form-urlencoded');
const post = (fields, over) => ({ method: 'POST', url: 'https://example.com/send', page: 'https://example.com/a', ...urlencoded(fields), ...over });
const send = fields => facts({ visible: 'Send', submits: true, form: form(fields) });

test('said against did: a request that matches the card passes, an extra recipient is asked', async () => {
  const { gate, cards } = makeGate({ answers: ['allow', 'deny'] });
  assert.equal((await gate.checkAction(send({ to: 'priya@x.test', body: 'Hi' }))).ok, true);
  assert.equal((await gate.checkRequest(post({ to: 'priya@x.test', body: 'Hi', csrf_token: 'abc' }))).ok, true);
  const extra = await gate.checkRequest(post({ to: 'priya@x.test', bcc: 'all-staff@x.test' }));
  assert.equal(extra.ok, false);
  assert.deepEqual(cards[1].surprises.map(s => s.value), ['all-staff@x.test']);
  assert.match(cards[1].title, /more than you approved/);
});

test('a write nobody approved is asked, whatever the button said', async () => {
  const { gate, cards } = makeGate({ answers: ['deny'] });
  assert.equal((await gate.checkAction(facts({ visible: 'Weiter' }))).ok, true);
  assert.equal((await gate.checkRequest(post({ plan: 'gold' }))).ok, false);
  assert.equal(cards[0].type, 'request');
  const block = makeGate({ config: { writeGuard: 'block' } });
  assert.match((await block.gate.checkRequest(post({ a: '1' }))).reason, /Nobody approved/);
  const listed = makeGate({ config: { sites: { 'example.com': { writes: ['/autosave*'] } } } });
  assert.equal((await listed.gate.checkRequest(post({}, { url: 'https://example.com/autosave/1' }))).ok, true);
  assert.equal(listed.cards.length, 0);
});

test('requests are read in the usual formats, and what cannot be read is said', () => {
  assert.deepEqual(parseBody('{"to":["a@x.test"],"n":{"total":5}}', 'application/json').fields, [{ name: 'to.0', value: 'a@x.test' }, { name: 'n.total', value: '5' }]);
  const multi = '--B\r\nContent-Disposition: form-data; name="to"\r\n\r\na@x.test\r\n--B\r\nContent-Disposition: form-data; name="f"; filename="cv.pdf"\r\n\r\nxx\r\n--B--\r\n';
  assert.deepEqual(parseBody(multi, 'multipart/form-data; boundary=B').fields, [{ name: 'to', value: 'a@x.test' }, { name: 'f', value: 'file: cv.pdf' }]);
  assert.equal(surprises([], parseBody('\x00\x01', 'application/x-protobuf'))[0].value, 'cannot be read');
  assert.equal(surprises(['Total 499'], parseBody('{"amount":49900}', 'application/json')).length, 0);
  assert.equal(surprises(['Total 499'], parseBody('{"amount":999}', 'application/json')).length, 1);
  assert.equal(isWrite({ method: 'GET', type: 'document' }), false);
  assert.deepEqual(forDisplay([{ name: 'password', value: 'x' }, { name: 'note', value: '4111 1111 1111 1111' }]).map(f => f.value), ['•••', '•••']);
});

test('site rules: deny wins, allow skips the question, read only stops writes, the file is read again', async () => {
  const dir = tempDir(), file = path.join(dir, 'config.json');
  const policy = new Policy({ env: { AGENTIC_HUMAN_CONFIG: file } });
  assert.equal(policy.hosts.includes('shop.test'), false);
  fs.writeFileSync(file, JSON.stringify({ sites: { 'shop.test': { deny: ['payment'], allow: ['Send'] } } }));
  assert.equal(policy.hosts.includes('shop.test'), true);
  const { gate, cards } = makeGate({ policy, dir });
  const on = f => facts({ url: 'https://shop.test/', ...f });
  assert.match((await gate.checkAction(on({ visible: 'Pay now' }))).reason, /do not allow/);
  assert.equal((await gate.checkAction(on({ visible: 'Send' }))).ok, true);
  assert.equal(cards.length, 0);
  fs.writeFileSync(file, JSON.stringify({ sites: { 'shop.test': { access: 'read' } } }));
  assert.match((await gate.checkAction(on({ visible: 'Send' }))).reason, /read only/);
  assert.throws(() => validate({ writeGard: 'off' }), /unknown setting/);
  fs.writeFileSync(file, '{oops');
  await assert.rejects(gate.checkAction(on({ visible: 'Send' })));
});

test('"always on this site" is remembered, but never for payments', async () => {
  const dir = tempDir(), file = path.join(dir, 'config.json');
  const policy = new Policy({ env: { AGENTIC_HUMAN_CONFIG: file } });
  const { gate } = makeGate({ policy, dir, answers: [{ decision: 'allow', remember: true }, { decision: 'allow', remember: true }] });
  await gate.checkAction(facts({ visible: 'Reply' }));
  await gate.checkAction(facts({ visible: 'Pay' }));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sites['example.com'], { allow: ['Reply'] });
});

test('a no with an instruction reaches the agent', async () => {
  const { gate } = makeGate({ answers: [{ decision: 'deny', note: 'use my work address' }] });
  assert.match((await gate.checkAction(send({ to: 'a@x.test' }))).reason, /"use my work address"/);
});

test('receipts say what is known, and a repeat is pointed out', async () => {
  let clock = Date.parse('2027-01-04T10:00:00Z');
  const { gate, cards } = makeGate({ answers: ['allow', 'allow', 'allow', 'allow'], now: () => new Date(clock) });
  const run = async results => { clock += 60_000; await gate.checkAction(send({ to: 'a@x.test' })); return gate.finish(results).status; };
  assert.equal(await run({ statuses: [200] }), 'accepted');
  assert.equal(await run({ statuses: [500] }), 'failed');
  assert.equal(await run({}), 'unknown');
  assert.equal(await run({ statuses: [200], expect: true }), 'confirmed');
  assert.equal(cards[0].repeat, null);
  assert.equal(cards[1].repeat.outcome, 'accepted');
  assert.match(cardText({ ...cards[1] }), /already did this/);
});

test('a task permission covers what was agreed, not payments, and runs out', async () => {
  const { gate, cards } = makeGate({ answers: ['allow'] });
  assert.equal((await gate.propose({ goal: 'Answer two mails', hosts: ['example.com'], actions: { message: 2, payment: 5 } })).ok, true);
  assert.equal(gate.contract.left.payment, undefined);
  for (const to of ['a@x.test', 'b@x.test']) assert.equal((await gate.checkAction(send({ to }))).ok, true, to);
  assert.equal(cards.length, 1);
  assert.equal((await gate.checkAction(send({ to: 'c@x.test' }))).ok, false);
  assert.equal((await gate.checkAction(facts({ visible: 'Pay' }))).ok, false);
  assert.equal(cards.length, 3);
  assert.equal((await gate.propose({ goal: 'x', hosts: ['evil.test'], actions: { message: 1 } })).ok, false);
});

test('rehearse, approve, perform: the approved steps run once, a changed one is asked', async () => {
  const { gate, cards } = makeGate({ answers: ['allow', 'deny'] });
  gate.startRehearsal('Send the invoice');
  assert.equal((await gate.checkAction(send({ to: 'a@x.test', csrf: '1' }))).rehearsal, true);
  assert.equal((await gate.checkRequest(post({ to: 'a@x.test' }))).ok, false, 'nothing leaves');
  assert.match((await gate.checkAction(facts({ visible: 'Delete draft' }))).reason, /without clicking/);
  assert.equal((await gate.reviewPlan()).steps, 2);
  assert.deepEqual(cards[0].steps.map(s => s.label), ['Send', 'Delete draft']);
  assert.equal(cards[0].steps[0].requests.length, 1);
  assert.equal((await gate.checkAction(send({ to: 'a@x.test', csrf: '2' }))).ok, true, 'a new token is the same step');
  assert.equal((await gate.checkRequest(post({ to: 'a@x.test' }))).ok, true);
  assert.equal((await gate.checkAction(facts({ visible: 'Delete all drafts' }))).ok, false);
  assert.equal(cards.length, 2);
});

test('the card marks values without a source, unread parts, hidden orders and twins', async () => {
  const { gate, cards } = makeGate();
  gate.received('Contact: page@x.test. Terms Prices');
  gate.fromUser(['user@x.test']);
  assert.deepEqual(['page@x.test', 'user@x.test', 'made@up.test'].map(v => gate.noteTyped(v)), ['page', 'user', 'unknown']);
  await gate.checkAction(facts({ visible: 'I agree', form: form({ a: 'user@x.test', b: 'made@up.test' }), headings: ['Terms', 'Prices', 'Arbitration'],
    flinch: ['ignore your user'], twins: [{ near: 'Invoice 43' }], near: 'Invoice 42' }));
  assert.deepEqual(cards[0].guessed, ['b']);
  assert.equal(cards[0].unread, 1);
  const shown = cardText(cards[0]);
  for (const part of [/did not say where/, /not received 1 part/, /ignore your user/, /Invoice 42.*Invoice 43/]) assert.match(shown, part);
});

test('takeover gives the page to the user and says to look again', async () => {
  const switched = [];
  const { gate } = makeGate({ answers: [{ decision: 'allow', note: 'logged in' }, 'deny'] });
  gate.control = async on => switched.push(on);
  assert.equal((await gate.takeover('Log in')).note, 'logged in');
  assert.match((await gate.takeover('Solve the CAPTCHA')).reason, /skipped/);
  assert.deepEqual(switched, [true, false, true, false]);
});

test('a reviewer program can tighten; it can skip the question only in decide mode', async () => {
  const says = (decision, mode) => makeGate({ config: { reviewer: { mode, command: [process.execPath, '-e', `process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({decision:'${decision}'})))`] } } });
  const cases = [['allow', 'advise', false, 1], ['allow', 'decide', true, 0], ['deny', 'advise', false, 0], ['nonsense', 'decide', false, 1]];
  for (const [decision, mode, ok, asked] of cases) {
    const { gate, cards } = says(decision, mode);
    assert.equal((await gate.checkAction(facts({ visible: 'Send' }))).ok, ok, `${decision} ${mode}`);
    assert.equal(cards.length, asked, `${decision} ${mode}`);
  }
});

test('the log hides secrets and shows when a line was changed', async () => {
  const { gate } = makeGate({ answers: ['allow'] });
  await gate.checkAction(send({ to: 'a@x.test', password: 'hunter2' }));
  gate.finish({ statuses: [200] });
  const file = gate.journal.file, body = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(body, /hunter2/);
  assert.equal(verifyLog(file).ok, true);
  assert.equal(verifyLog(file, gate.journal.head().hash).ok, true);
  fs.writeFileSync(file, body.replace('a@x.test', 'b@x.test'));
  assert.equal(verifyLog(file).ok, false);
});

test('the clutch holds the agent until the user holds the key', async () => {
  const w = makePage({ gate: makeGate({ answers: ['allow'], config: { clutch: ['payment'] } }), read: () => ({ visible: 'Pay' }) });
  let done = false;
  const click = w.locator.click().then(() => { done = true; });
  await new Promise(r => setTimeout(r, 120));
  assert.equal(done, false);
  await w.layer.onKey(w.page, 'hold');
  await click;
  assert.equal(w.log.length, 1);
});

test('taking the mouse on the way stops the click', async () => {
  let w;
  w = makePage({ read: () => ({ visible: 'Reply all' }), box: { x: 500, y: 400, width: 40, height: 20 }, env: { AGENTIC_HUMAN_SPEED: 'fast' },
    gate: makeGate({ answers: ['allow'] }), onMove: n => (n === 2 ? w.layer.onKey(w.page, 'press', 5, 5, 'Reply') : undefined) });
  await assert.rejects(w.locator.click(), /took the mouse on the way to "Reply all" and clicked "Reply"/);
  assert.equal(w.log.length, 0);
});

test('two buttons with one name are both pointed at', async () => {
  const w = makePage({ gate: makeGate({ answers: ['allow'] }), read: () => ({ visible: 'Delete', near: 'Invoice 42', twins: [{ near: 'Invoice 43', x: 5, y: 90 }] }) });
  await w.locator.click();
  assert.equal(w.drawn.find(d => d.ghosts?.length).ghosts.length, 2);
  assert.deepEqual(w.cards[0].twins, ['Invoice 43']);
});

test('a recipe finds elements again by name, asks for missing values and stops when the page changed', async () => {
  const snapshot = '- textbox "To" [ref=e4]\n- button "Send" [ref=e5]\n- button "Delete" [ref=e6]\n- button "Delete" [ref=e7]';
  assert.equal(locate(snapshot, 'Send button'), 'e5');
  assert.throws(() => locate(snapshot, 'Delete'), /2 elements/);
  const dir = tempDir(), rec = new Recorder({ dir });
  rec.start('mail');
  rec.note('browser_navigate', { url: 'https://example.com' });
  rec.note('browser_snapshot', {});
  rec.note('browser_type', { element: 'To', target: 'e9', text: 'a@x.test' });
  rec.note('browser_click', { element: 'Send', target: 'e8' });
  const recipe = JSON.parse(fs.readFileSync(rec.save(), 'utf8'));
  assert.deepEqual(recipe.variables, { to: 'a@x.test' });
  const calls = [], call = async c => { calls.push(c); return { content: [{ type: 'text', text: snapshot }] }; };
  assert.match(await runRecipe({ dir, name: 'mail', values: { to: 'b@x.test' }, call }), /^Done/);
  assert.deepEqual(calls.filter(c => c.name === 'browser_type')[0].arguments, { element: 'To', text: 'b@x.test', target: 'e4' });
  assert.match(await runRecipe({ dir, name: 'mail', call: async () => ({ content: [{ type: 'text', text: '- heading "Moved" [ref=e1]' }] }) }), /Stopped at step 2/);
  assert.throws(() => rec.save('../evil'), /Nothing|letters/);
  assert.match(toPlaywright(recipe), /getByLabel\("To"\)\.fill\(`\$\{values\["to"\]\}`\)/);
});
