'use strict';
// PreToolUse hook. Decides whether a browser call needs the user's approval and
// records that decision so the page layer can cross-check it.
const fs = require('fs');
const path = require('path');
const { isRisky, isSearch } = require('./risk.cjs');

const ASK = 'ask', DENY = 'deny', PASS = 'pass';

function decide(toolName, input = {}) {
  const tool = toolName.split('__').pop();
  const element = input.element || '';
  switch (tool) {
    case 'browser_run_code_unsafe':
      return [DENY, 'Raw code skips the calm pace and the approval checks. Use the click, type and snapshot tools.'];
    case 'browser_evaluate':
      return [ASK, 'The agent wants to run a script inside the page.'];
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

function main(stateFile) {
  const call = JSON.parse(fs.readFileSync(0, 'utf8'));
  const [decision, reason] = decide(call.tool_name, call.tool_input);
  // Overwritten on every call, so an approval never carries over to the next one.
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ asked: decision === ASK }));
  if (decision === PASS) return; // silent: normal permission rules apply
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: `Calm browser: ${reason}`,
    },
  }));
}

if (require.main === module) {
  try {
    main(process.argv[2]);
  } catch (e) {
    process.stderr.write(`Calm browser guard failed, call blocked: ${e.message}`);
    process.exit(2);
  }
}

module.exports = { decide };
