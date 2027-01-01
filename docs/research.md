# Research notes

Checked on 2026-12-28. "Source read" means the published code or official docs were read. "Page only" means
the project's own description, not tested.

## What decided the design

| Finding | Basis | Decision |
|---|---|---|
| `browser_type` with `slowly: true` types one character at a time but passes no delay | Source read, `@playwright/mcp` 0.0.83 | Pace needs code, not only instructions |
| `--init-page` runs a file against Playwright's page object | Source read, 0.0.83 | Pace layer hooks in there |
| Version 0.2, replaced in 0.3: a `PreToolUse` hook returning `ask` normally prompts the user, also in auto mode | [Hooks docs](https://code.claude.com/docs/en/hooks) | Approval is a hook, not only a rule in the skill |
| Version 0.2: a hook that fails or times out lets the call through unless `onFailure` is `block` | Same | `onFailure: "block"` |
| `${CLAUDE_SKILL_DIR}` is documented for skill text and `allowed-tools`, not hook commands. Plugins have `${CLAUDE_PLUGIN_ROOT}` | [Skills docs](https://code.claude.com/docs/en/skills) | Ship as a plugin |

## What changed in 0.4

Automation mode was added: a stealth browser and paid CAPTCHA solving. Earlier notes below say that the project
avoids getting past bot detection. **That now holds only for the default mode.** Automation mode is off until the
user turns it on, and its packages are installed separately.

| Decision | Reason |
|---|---|
| Nothing given earlier covers a risky action in this mode | Nobody may be watching the browser |
| A daily limit on paid attempts, 10 unless changed | The agent can ask for an attempt as often as it likes |

## What changed in 0.3

Checked on 2026-12-30 and 31.

| Finding | Basis | Decision |
|---|---|---|
| In 0.2 an approval was stored for the next click, whatever it was. In a test, 18 of 20 approvals covered a different button | Reproduced with a script | An approval is tied to one action and used once, and the page is read again just before the click |
| Two sessions counting at once lost 14 of 40 actions | Reproduced with a script | Counts are written under a lock |
| Hooks exist only in Claude Code | Docs read | Approvals moved into an MCP server that works with any client |
| MCP clients can show a question from the server (elicitation), but not all do | Specification read | Ask through the client, else on a local page |
| A button's label does not prove what it sends | turbo-browser-mcp, source read | Requests are held and compared with what the user saw |

## Existing projects

| Project | What it offers | Why not used as is |
|---|---|---|
| [humanpace](https://github.com/PRIMITIFA/humanpace) (page only) | Human-paced typing and mouse | Python; Playwright MCP is Node. New project, 0 stars |
| [human-input](https://github.com/heydryft/human-input) (page only) | Same, for Node | States passing bot detection as a goal, which the default mode avoids |
| [AI-Browser-Assistant](https://github.com/Bhargava22-cpu/AI-Browser-Assistant) (search summary only) | Mail draft waits for Send or Discard | A full app, not an add-on for Claude Code |
| [turbo-browser-mcp](https://github.com/Tthanh2k6/turbo-browser-mcp) (source read) | Write guard at the network, double-send check | Ideas used, see THIRD_PARTY.md |
| [browser-use-permission-layer](https://github.com/49Agents/browser-use-permission-layer) (source read) | Proxy that asks before a tool runs | Pattern used. It approves tools, not what a form contains |
| [laptop251 guide](https://laptop251.com/creating-skills-for-ai-agents-that-automate-browsers/) (page only) | Rules for browser skills | Written rules only. Used: fresh approval each time, check results, retry once, stop at CAPTCHAs |

## Open questions

- Google sign-in: [reports](https://github.com/microsoft/playwright/issues/19420) show "This browser or app may not
  be secure" in automated browsers. If it happens here, Playwright MCP's `--extension` mode, which connects to
  the user's normal Chrome, is the option to test.
- Rich editors such as Gmail's message body need a live test for letter-by-letter typing.
