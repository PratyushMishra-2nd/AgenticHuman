'use strict';
// For your own agent code:
//
//   const { createHuman } = require('agentic-human');
//   const human = await createHuman(page, { onApproval: async card => ({ decision: 'allow' }) });
//   await page.getByRole('button', { name: 'Send' }).click(); // asks first
const { Gate } = require('./gate.cjs');
const { Policy } = require('./policy.cjs');
const { ApprovalWindow, cardText } = require('./approver.cjs');
const { Layer, patch, useLayer } = require('./calm-page.cjs');
const { dataDir } = require('./proxy.cjs');

/**
 * Puts one page, and every page opened from it, behind the gate.
 * onApproval(card) returns { decision: "allow" | "deny", note }. Without it, questions
 * open in a page on this computer. config takes the same keys as config.json.
 */
async function createHuman(page, { onApproval, config, dir = dataDir(), hosts } = {}) {
  const rules = hosts ? { ...config, sites: { ...Object.fromEntries(hosts.map(h => [h, {}])), ...config?.sites } } : config;
  const policy = new Policy({ config: rules || null });
  const gate = new Gate({ dir, policy });
  const window = onApproval ? null : new ApprovalWindow({ gate, timeoutMs: policy.rules.approvalTimeoutSec * 1000 });
  gate.askUser = onApproval || (card => window.ask(card));
  const layer = new Layer({ gate, policy });
  patch(Object.getPrototypeOf(page.locator('html')));
  const context = page.context();
  useLayer(layer, context);
  gate.control = (on, message) => layer.setUserControl(page, on, message);
  await layer.attach(page);
  context.on('page', p => layer.attach(p).catch(() => {}));
  return {
    page, gate,
    /** What your agent says it is about to do, in words. Shown next to what the page says. */
    say: text => gate.begin({ element: text }),
    fromUser: (...values) => gate.fromUser(values),
    expect: expectation => gate.expect(expectation),
    propose: task => gate.propose(task),
    rehearse: goal => gate.startRehearsal(goal),
    reviewPlan: () => gate.reviewPlan(),
    takeover: message => gate.takeover(message),
    pause: () => gate.setPaused(true), resume: () => gate.setPaused(false), stop: () => gate.stop(),
    status: () => gate.status(),
    close: () => window?.close(),
  };
}

module.exports = { createHuman, Gate, Policy, cardText };
