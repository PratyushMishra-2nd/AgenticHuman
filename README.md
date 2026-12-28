<div align="center">

# AgenticHuman

**Browser automation you can watch, pause and approve.**

A Claude Code plugin. The agent moves a visible cursor, types letter by letter,<br>
and asks you before it sends, pays or deletes.

![Version 0.2.0](https://img.shields.io/badge/version-0.2.0-blue)
![Status: early](https://img.shields.io/badge/status-early-orange)
![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-8A63D2)
![Node 18 or newer](https://img.shields.io/badge/node-%3E%3D18-339933)
[![MIT licence](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[Quick start](#quick-start) · [Allow your sites](#allowed-hosts) · [Caps](#schedule-and-caps) · [Page audit](#page-audit) · [Limits](#limits)

<img src="docs/images/practice-form.png" width="624" alt="A local practice form filled in by the agent, with its blue cursor on the Send button">

</div>

> [!IMPORTANT]
> This is a safety aid, not a security boundary. It does not hide that the browser is automated and does not try to pass bot checks.

## Why use it

| | |
|---|---|
| 👀 **You can follow it** | A visible cursor on a curved path, steady typing, one step at a time |
| ✋ **You stay in charge** | A permission prompt before send, submit, pay and delete. **F9** pauses |
| 🔒 **It stays where you put it** | Only hosts you allow. Everything else is refused |
| 🐢 **It does not hammer sites** | Daily caps, gaps between actions, working hours |
| 🔍 **It tells the truth about itself** | A built-in audit shows what a site can see |

The plugin reads the button's real label too. If the agent calls a "Send" button something else, the
click is refused.

## Quick start

**You need:** [Claude Code](https://claude.com/claude-code) 2.1.295 or newer, Node.js 18 or newer, and
Google Chrome. Tried on Windows.

**1. Install**, inside Claude Code:

```
/plugin marketplace add PratyushMishra-2nd/AgenticHuman
/plugin install agentic-human@agentic-human
```

**2. Restart** Claude Code.

**3. Try it.** `example.com` works with no setup:

```
Open https://example.com in the calm browser and tell me what is on the page.
```

```
/agentic-human:audit-page https://example.com
```

**4. Add your own site** before starting Claude Code:

<table>
<tr><th>PowerShell</th><th>bash / zsh</th></tr>
<tr><td>

```powershell
$env:AGENTIC_HUMAN_ARGS = "--allow-host staging.example.org"
claude
```

</td><td>

```bash
AGENTIC_HUMAN_ARGS="--allow-host staging.example.org" claude
```

</td></tr>
</table>

The plugin keeps its own browser profile. Sign in by hand the first time; the agent never types
passwords. Some sites, Google among them, may refuse sign-in in an automated browser.

## How it works

```mermaid
flowchart LR
    A[Claude] --> B{Approval hook}
    B -- "unlisted host, cap or off hours" --> X[Refused]
    B -- risky action --> C[You approve]
    B -- ordinary action --> D[Pace layer]
    C --> D
    D --> E[Visible Chrome]
```

| Part | Job |
|---|---|
| [Skill](skills/calm-browser/SKILL.md) | Tells the agent how to work: one step at a time, say it first, check after |
| [Approval hook](scripts/guard.cjs) | Asks before risky actions, applies the host list and schedule |
| [Pace layer](scripts/calm-page.cjs) | Paces clicks and typing inside Playwright, keeps the browser on allowed hosts |
| [Scheduler](scripts/scheduler.cjs) | Daily and per-host caps, warm-up, gaps, working hours |
| [Page audit](scripts/audit.cjs) | Reports what a site can see of the automation |

## Allowed hosts

Allowed from the start: `example.com`, `localhost`, `127.0.0.1` and `[::1]`. Add others with one
`--allow-host` per host in `AGENTIC_HUMAN_ARGS`:

```bash
AGENTIC_HUMAN_ARGS="--allow-host staging.example.org --allow-host *.qa.example.org" claude
```

- A host name matches exactly. `*.qa.example.org` matches its subdomains, not `qa.example.org` itself.
- A site that sends you to another host to sign in needs that host too.
- Links, forms, popups and addresses the agent asks for are blocked before any request is made.
- **A redirect is different:** the other host receives the first request, then the page is closed to a
  blank tab.
- Frames embedded in an allowed page are not checked.

## Controls and settings

**F9** in the browser window pauses and resumes. The cursor turns orange while paused.

> [!NOTE]
> F9 is handled inside the page, so the site can detect it and can see the key press. It works only
> while the browser window has focus.

| Environment variable | Effect |
|---|---|
| `AGENTIC_HUMAN_ARGS="--allow-host <host>"` | Allow one more host |
| `AGENTIC_HUMAN_ARGS="--ignore-hours"` | Testing only: risky actions at any hour. Caps and gaps still apply |
| `AGENTIC_HUMAN_SPEED` | `calm` (default), `normal` or `fast` |
| `AGENTIC_HUMAN_TYPOS=off` | No simulated typing slips |
| `AGENTIC_HUMAN_LIMITS` | Path to your own limits file |

Set them before starting Claude Code. Several flags go in one value, separated by spaces.

## Schedule and caps

These apply to actions that can send, submit or delete, and to opening profiles.

| Cap | Counts | Per day |
|---|---|---|
| `profile_view` | Opening or clicking a link to an address such as `/in/name` or `/users/name` | 40 |
| `invite` | Clicks labelled "Invite", "Invitation" or "Connect" | 15 |
| `message` | Send, reply, post, publish, share or submit, and Enter to submit | 20 |
| `other` | Other risky actions, such as delete or pay | 50 |

- **Gaps:** 60 to 120 seconds between these actions. About one time in ten, a break of 5 to 15 minutes.
- **Hours:** Monday to Friday, 09:00 to 18:00, local time. Reading pages still works outside them.
- **Warm-up:** a new host starts at 30% of each cap, so expect low numbers in the first two weeks.
- **Repeats:** the same action on the same target within 10 seconds is refused.
- A prompt you decline is not counted.

<details>
<summary><b>Time of day and warm-up in detail</b></summary>

<br>

The day's total may reach only a share of the cap, depending on the hour:

| Time | Share |
|---|---|
| 10:00 to 12:00 and 14:00 to 16:00 (peaks) | 100% |
| 12:00 to 13:30 (lunch) | 40% |
| Other working hours | 70% |

So after 9 messages in the morning, none can go at lunch, where the limit is 8 of 20.

**Warm-up** runs per host, counted from the first action there: 30% on days 1 to 7, 60% on days 8 to
14, then full. It combines with the time of day, so a new host allows 6 messages at a peak and 2 at
lunch. This applies to accounts you have had for years too, unless you set `accountSince`.

Each host has its own cap, and all hosts together share the overall one.

</details>

### Changing the caps

Put `limits.json` in the plugin data folder, usually
`~/.claude/plugins/data/agentic-human-agentic-human/`, with only the values you want to change:

```json
{
  "limits": { "message": 10 },
  "hostLimits": { "staging.example.org": { "invite": 3 } },
  "accountSince": { "staging.example.org": "2025-01-15" }
}
```

<details>
<summary><b>All keys</b></summary>

<br>

| Key | Default | Meaning |
|---|---|---|
| `limits` | 40, 15, 20, 50 | Overall daily caps, as above |
| `hostLimits` | `{}` | Caps for one host |
| `accountSince` | `{}` | When an account began, by host or `"*"`, to skip warm-up |
| `warmup` | `[{ "untilDay": 7, "factor": 0.3 }, { "untilDay": 14, "factor": 0.6 }]` | Warm-up steps. `[]` turns it off |
| `timeOfDay` | Peaks and lunch, as above | List of `{ "from", "to", "factor" }` |
| `offPeakFactor` | `0.7` | Share outside those windows |
| `delaySec` | `[60, 120]` | Gap range in seconds |
| `longBreak` | `{ "chance": 0.1, "sec": [300, 900] }` | Longer breaks |
| `dedupeSec` | `10` | Window for refusing a repeat. `0` turns it off |
| `workDays` | `[1, 2, 3, 4, 5]` | Sunday is 0 |
| `workStart`, `workEnd` | `"09:00"`, `"18:00"` | Working hours |
| `profilePattern` | `^/(in\|profile\|profiles\|user\|users\|u)/[^/]+` | What counts as a profile path |

A damaged limits or counts file blocks these actions and does not reset the counts.
`--ignore-hours` also turns off the time-of-day shares, but not warm-up or caps.

To see today's counts, from a clone of this repository:

```
node scripts/scheduler.cjs <plugin data folder>
```

</details>

## Page audit

```
/agentic-human:audit-page                          # the current page
/agentic-human:audit-page http://localhost:3000    # open, then audit
/agentic-human:audit-page --json                   # full result, also saved to a file
/agentic-human:audit-page self-test                # plants fake traces and checks they are found
```

The audit **reports**. It does not hide anything.

| Severity | Findings |
|---|---|
| **High:** one check tells a site | `navigator.webdriver` is `true`, headless user agent, Playwright's globals |
| **Medium** | This plugin's cursor and F9 globals, replaced functions, injected scripts |
| **Info** | Frames that could not be inspected |

Expect `navigator.webdriver`: the plugin turns off the Playwright MCP default that would hide it.

<details>
<summary><b>What the audit cannot see</b></summary>

<br>

- Frames from the same origin are scanned, up to five deep. **Cross-origin frames cannot be inspected.**
  They are listed, so do not read their lack of findings as clean.
- Frames inside shadow roots are not found.
- Event listeners cannot be listed from a page.
- A clean result would not mean a site cannot tell.

`--json` saves to `.playwright-mcp/page-audit.json` in your project.

</details>

## Human-like pace

The pace is there so you can follow along. It does not hide automation: the audit shows what a site
can still see.

<details>
<summary><b>Mouse, typing and scrolling in detail</b></summary>

<br>

**Mouse**

- Follows a curve: nearly straight under 30 px, more bowed over longer distances.
- Trembles by 1 to 3 px on the way, and about one move in twelve stops for 50 to 200 ms.
- About 30% of longer moves run 3 to 8 px past the target and come back.
- Clicks a random point near the middle. Before a click it hovers for 100 to 300 ms, moving 1 to 2 px.

**Typing**

- Keys are 50 to 200 ms apart at `calm` speed, and the first two are 1.5 times slower.
- Pauses of 150 to 400 ms after punctuation, and about 200 ms between words.
- Slips: 4% of letters inside a word and 2% of last letters, never the first. Half the slips inside a
  word are noticed one letter late and need two Backspaces.
- Slips happen only in plain text inputs and text areas, where the result is read back and repaired if
  it differs. Rich editors, email and search fields get none.

**Scrolling** to a target outside the window uses the wheel, in steps of 80 to 300 px that slow down.
Now and then it goes too far and comes back.

The `fast` speed drops the tremor, overshoot, hesitation, hover and slips. The ranges are fixed in
[human-input.cjs](scripts/human-input.cjs) and [calm-page.cjs](scripts/calm-page.cjs).

</details>

## Troubleshooting

| You see | What to do |
|---|---|
| `is not on the allowed host list` | Add the host with `--allow-host` and restart Claude Code |
| `Outside working hours` | Wait, change `workStart` and `workEnd`, or use `--ignore-hours` while testing |
| `Daily cap reached` | Wait until tomorrow, or raise the cap. New hosts are in warm-up |
| `The same action ran less than 10s ago` | Check whether the first one worked before repeating it |
| `this is a password field` | Sign in by hand in the browser window |
| `Browser is already in use` | Close the other session that is using the plugin |

## Limits

- **Early.** Browser behaviour was tested in Chrome on Windows against local practice pages, with a
  script standing in for Claude Code. Not yet tried on Gmail or other real sites.
- Risky labels are matched in English only.
- Vague buttons such as "Continue" or "OK" get no automatic prompt and are not counted. The skill tells
  the agent to ask in chat.
- Caps count actions, not results. "Connect" followed by "Send invitation" counts twice.
- A profile opened by script, or by pressing Enter on a link, is not counted.
- If the plugin cannot tell which host a tab is on, the action counts under `unknown`.
- Use one session at a time. Two share one browser profile, approval record and set of counts.
- Very long texts are typed faster, to stay near 90 seconds.
- This is a safety aid, not a security boundary.

It does not hide that the browser is automated and does not try to pass bot checks.

Follow the terms of any site you automate. Many restrict automation, whatever its pace.

## Upgrading from 0.1.1

<details>
<summary><b>Changes that affect what the plugin will do</b></summary>

<br>

- Only `example.com` and `localhost` work until you [allow other hosts](#allowed-hosts).
- Risky actions stop outside working hours and have daily caps and gaps.
- Every host starts in warm-up, including accounts you have used for years. Set `accountSince` to skip it.
- Caps are lower at lunch and outside peak hours.
- `navigator.webdriver` is now `true`, so some sites may refuse more often.
- "Connect" and "Invitation" now need approval.
- The same action twice within 10 seconds is refused.
- Opening a profile through a link counts against the profile cap.

</details>

## Develop

```
git clone https://github.com/PratyushMishra-2nd/AgenticHuman
cd AgenticHuman
node --test test/*.test.cjs
claude plugin validate .
claude --plugin-dir .    # try your changes; disable the installed copy first
```

No dependencies to install. Design reasons and sources: [docs/research.md](docs/research.md).

## License

[MIT](LICENSE)
