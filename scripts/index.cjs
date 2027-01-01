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
  gate.solver = () => layer.solveCaptcha(page);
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
    /** { captcha: true } lets automation mode try first. */
    takeover: (message, options) => gate.takeover(message, options),
    pause: () => gate.setPaused(true), resume: () => gate.setPaused(false), stop: () => gate.stop(),
    status: () => gate.status(),
    close: () => window?.close(),
  };
}

/** { browser, context, page } from the stealth launcher. Takes the options in src/stealth/README.md. */
const launchStealthBrowser = options => require('./captcha.cjs').loadStealth().launchStealthBrowser(options);

module.exports = { createHuman, launchStealthBrowser, Gate, Policy, cardText };
