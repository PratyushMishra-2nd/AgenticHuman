# Research notes

Checked on 2026-12-28. "Source read" means the published code or official docs were read. "Page only" means
the project's own description, not tested.

## What decided the design

| Finding | Basis | Decision |
|---|---|---|
| `browser_type` with `slowly: true` types one character at a time but passes no delay | Source read, `@playwright/mcp` 0.0.83 | Pace needs code, not only instructions |
| `--init-page` runs a file against Playwright's page object | Source read, 0.0.83 | Pace layer hooks in there |
| A `PreToolUse` hook returning `ask` normally prompts the user, also in auto mode | [Hooks docs](https://code.claude.com/docs/en/hooks) | Approval is a hook, not only a rule in the skill |
| A hook that fails or times out lets the call through unless `onFailure` is `block` | Same | `onFailure: "block"` |
| `${CLAUDE_SKILL_DIR}` is documented for skill text and `allowed-tools`, not hook commands. Plugins have `${CLAUDE_PLUGIN_ROOT}` | [Skills docs](https://code.claude.com/docs/en/skills) | Ship as a plugin |

## Existing projects

| Project | What it offers | Why not used as is |
|---|---|---|
| [humanpace](https://github.com/PRIMITIFA/humanpace) (page only) | Human-paced typing and mouse | Python; Playwright MCP is Node. New project, 0 stars |
| [human-input](https://github.com/heydryft/human-input) (page only) | Same, for Node | States passing bot detection as a goal, which this project avoids |
| [AI-Browser-Assistant](https://github.com/Bhargava22-cpu/AI-Browser-Assistant) (search summary only) | Mail draft waits for Send or Discard | A full app, not an add-on for Claude Code |
| [laptop251 guide](https://laptop251.com/creating-skills-for-ai-agents-that-automate-browsers/) (page only) | Rules for browser skills | Written rules only. Used: fresh approval each time, check results, retry once, stop at CAPTCHAs |

## Open questions

- Google sign-in: [reports](https://github.com/microsoft/playwright/issues/19420) show "This browser or app may not
  be secure" in automated browsers. If it happens here, Playwright MCP's `--extension` mode, which connects to
  the user's normal Chrome, is the option to test.
- Rich editors such as Gmail's message body need a live test for letter-by-letter typing.
