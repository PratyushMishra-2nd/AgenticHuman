'use strict';
// Approval hook. Before a browser call it refuses hosts that are not allowed,
// applies the schedule and asks the user about risky actions. After the call it
// counts the action. The page layer cross-checks the recorded approval.
const fs = require('fs');
const path = require('path');
const { isRisky, isSearch } = require('./risk.cjs');
const { loadSettings, isAllowedUrl, refusal } = require('./settings.cjs');
const { HumanBehaviorScheduler, DEFAULTS, fingerprint } = require('./scheduler.cjs');
const { auditSource, selfTestSource } = require('./audit.cjs');

const ASK = 'ask', DENY = 'deny', PASS = 'pass';
// Longer waits are refused instead. Must stay below the hook timeout in hooks.json.
const MAX_HOLD_MS = 150_000;
const AUDITS = { 'agentic-human:audit': auditSource, 'agentic-human:audit-selftest': selfTestSource };
const SUBMIT_KEYS = /(^|\+)(Enter|NumpadEnter)$/i;

const navigationUrl = (tool, input) =>
  tool === 'browser_navigate' || (tool === 'browser_tabs' && input.action === 'new') ? input.url : undefined;

function decide(toolName, input = {}, settings = loadSettings({})) {
  const tool = toolName.split('__').pop();
  const element = input.element || '';
  const url = navigationUrl(tool, input);
  if (url && !isAllowedUrl(url, settings.hosts)) return [DENY, refusal(url)];
  switch (tool) {
    case 'browser_run_code_unsafe':
      return [DENY, 'Raw code skips the calm pace and the approval checks. Use the click, type and snapshot tools.'];
    case 'browser_evaluate': {
      const audit = AUDITS[String(input.function || '').trim()];
      return audit
        ? [ASK, 'Run the page audit. It only reports what the site can see.',
          { function: audit(), ...(input.filename && { filename: input.filename }) }]
        : [ASK, 'The agent wants to run a script inside the page.'];
    }
    case 'browser_file_upload':
      return [ASK, `Upload files: ${(input.paths || []).join(', ') || '(none, cancels the picker)'}`];
    case 'browser_drop':
      return [ASK, `Drop files or data on "${element}": ${(input.paths || []).join(', ')}`];
    case 'browser_handle_dialog':
      return input.accept ? [ASK, 'Accept the dialog shown by the page.'] : [PASS];
    case 'browser_press_key':
      return /(^|\+)(Enter|NumpadEnter|Space| |Delete)$/i.test(input.key || '')
        ? [ASK, `Press ${input.key === ' ' ? 'Space' : input.key}. This can submit, send or delete.`] : [PASS];
    case 'browser_click':
      if (!element.trim())
        return [DENY, 'Add "element" with the exact visible label of what you are clicking, then retry.'];
      return isRisky(element) ? [ASK, `Click "${element}".`] : [PASS];
    case 'browser_type':
      return input.submit && !isSearch(element)
        ? [ASK, `Type into "${element || 'a field'}" and press Enter to submit it.`] : [PASS];
    default:
      return [PASS];
  }
}

/** Which daily cap a call counts against, or null if it is not limited. */
function categorize(toolName, input = {}, profilePattern = DEFAULTS.profilePattern) {
  const tool = toolName.split('__').pop();
  const element = input.element || '';
  const url = navigationUrl(tool, input);
  if (url) {
    try {
      const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`; // typed without a scheme
      return new RegExp(profilePattern, 'i').test(new URL(full).pathname) ? 'profile_view' : null;
    } catch {
      return null;
    }
  }
  if (tool === 'browser_click') {
    if (!isRisky(element)) return null;
    if (/\b(invite|invitation|connect)\b/i.test(element)) return 'invite';
    return /\b(send|message|reply|post|publish|tweet|share|submit)\b/i.test(element) ? 'message' : 'other';
  }
  if (tool === 'browser_type') return input.submit && !isSearch(element) ? 'message' : null;
  if (tool === 'browser_press_key') {
    if (SUBMIT_KEYS.test(input.key || '')) return 'message';
    return /(^|\+)(Space| |Delete)$/i.test(input.key || '') ? 'other' : null;
  }
  return null;
}

const withScheme = url => (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);

/** Which host an action is for, and a fingerprint to spot an immediate repeat. */
function identify(toolName, input, category, dir) {
  const tool = toolName.split('__').pop();
  const url = navigationUrl(tool, input);
  let host = 'unknown';
  if (url) {
    try { host = new URL(withScheme(url)).hostname; } catch {}
    return { host, key: fingerprint(category, withScheme(url)) };
  }
  try {
    // Written by the page layer: clicks and key presses carry no address.
    host = JSON.parse(fs.readFileSync(path.join(dir, 'page.json'), 'utf8')).host || host;
  } catch {}
  return { host, key: fingerprint(host, tool, input.element, input.target, input.key, input.text) };
}

// Hooks are one-shot processes, so blocking the thread is the simple way to wait.
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function main(stateFile) {
  const call = JSON.parse(fs.readFileSync(0, 'utf8'));
  const settings = loadSettings();
  const dir = path.dirname(stateFile);
  const scheduler = () => HumanBehaviorScheduler.forDataDir(dir, { ignoreHours: settings.ignoreHours });
  const input = call.tool_input || {};

  // A failed action is counted too: the click may have gone through.
  // A declined prompt runs neither event, so it is never counted.
  if (call.hook_event_name === 'PostToolUse' || call.hook_event_name === 'PostToolUseFailure') {
    const failure = call.error || (call.tool_response?.isError ? JSON.stringify(call.tool_response) : '');
    if (String(failure).includes('Error: Stopped:')) return; // the page layer refused: nothing was clicked
    const s = scheduler();
    const category = categorize(call.tool_name, input, s.config.profilePattern);
    if (category) s.record(category, identify(call.tool_name, input, category, dir));
    return;
  }

  let [decision, reason, updatedInput] = decide(call.tool_name, input, settings);
  if (decision !== DENY) {
    const s = scheduler();
    const category = categorize(call.tool_name, input, s.config.profilePattern);
    const slot = category && s.check(category, identify(call.tool_name, input, category, dir));
    if (slot && !slot.ok) {
      [decision, reason] = [DENY, `${slot.reason} Skip this action and tell the user. Do not try another route.`];
    } else if (slot && slot.waitMs > MAX_HOLD_MS) {
      const next = new Date(Date.now() + slot.waitMs).toTimeString().slice(0, 5);
      [decision, reason] = [DENY, `Taking a longer break. Next slot at ${next}. Stop and tell the user.`];
    } else if (slot && slot.waitMs) {
      sleepSync(slot.waitMs);
    }
  }

  // Overwritten on every call, so an approval never carries over to the next one.
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ asked: decision === ASK }));

  const output = {};
  if (settings.headless && decision !== DENY && navigationUrl(call.tool_name.split('__').pop(), input))
    output.systemMessage = 'Calm browser: headless mode puts "HeadlessChrome" in the user agent, so sites can see it.';
  if (decision !== PASS) {
    output.hookSpecificOutput = {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: `Calm browser: ${reason}`,
      ...(updatedInput && { updatedInput }),
    };
  }
  // Silent when there is nothing to say: normal permission rules apply.
  if (Object.keys(output).length) process.stdout.write(JSON.stringify(output));
}

if (require.main === module) {
  try {
    main(process.argv[2]);
  } catch (e) {
    process.stderr.write(`Calm browser guard failed, call blocked: ${e.message}`);
    process.exit(2);
  }
}

module.exports = { decide, categorize };
