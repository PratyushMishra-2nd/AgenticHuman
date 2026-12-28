# AgenticHuman

A Claude Code plugin for browser work you can watch. The agent moves a visible cursor, types letter by
letter, and asks before it sends, pays or deletes.

> **Status: 0.1.1, early.** Tested in Chrome on Windows with a local practice page. Not yet tested on Gmail or other real sites.

## What it does

| Part | Job |
|---|---|
| [Skill](skills/calm-browser/SKILL.md) | Tells the agent how to work: one step at a time, say it first, check after |
| [Pace layer](scripts/calm-page.cjs) | Slows clicks and typing inside Playwright, so the agent cannot rush |
| [Approval hook](scripts/guard.cjs) | Shows a permission prompt before risky clicks and submits |

The pace layer also reads the button's real label. If the agent calls a "Send" button something else,
the click is refused.

## Install

Needs Claude Code, Node.js and Chrome.

```
/plugin marketplace add PratyushMishra-2nd/AgenticHuman
/plugin install agentic-human@agentic-human
```

Restart Claude Code, then ask: *"Calmly write a test mail to myself in Gmail and stop before Send."*

The plugin uses its own browser profile. Log in by hand the first time. Google sometimes refuses
sign-in in a browser started by automation.

## Controls

- **F9** in the browser window pauses and resumes. The cursor turns orange while paused.
- **Speed:** set the environment variable `AGENTIC_HUMAN_SPEED` to `calm` (default), `normal` or `fast`
  before starting Claude Code.

## Limits

- Risky labels are matched in English only.
- Vague buttons such as "Continue" or "OK" get no automatic prompt. The skill tells the agent to ask in chat.
- Two sessions using the plugin at once share one browser profile and one approval record. Use one at a time.
- Very long texts are typed faster, to stay near 90 seconds.
- This is a safety aid, not a security boundary.

It does not hide that the browser is automated and does not try to pass bot checks.

## Develop

```
node --test test/*.test.cjs
claude plugin validate .
```

Design reasons and sources: [docs/research.md](docs/research.md).
