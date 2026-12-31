<div align="center">

# AgenticHuman

**Rehearse, approve, perform.**

Your AI agent practises in a real browser, shows you exactly what it would send,<br>
then does it in front of you once you say yes. Works with any MCP client.

![Version 0.3.0](https://img.shields.io/badge/version-0.3.0-blue)
![Status: early](https://img.shields.io/badge/status-early-orange)
![Any MCP client](https://img.shields.io/badge/MCP-any%20client-8A63D2)
![Node 18 or newer](https://img.shields.io/badge/node-%3E%3D18-339933)
[![MIT licence](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[Quick start](#quick-start) · [What you approve](#what-you-approve) · [Your sites](#your-sites) · [Library](#use-it-in-your-own-code) · [Limits](#limits)

<img src="docs/images/practice-form.png" width="624" alt="A local practice form filled in by the agent, with its blue cursor on the Send button">

</div>

> [!IMPORTANT]
> This is a safety aid, not a security boundary. It does not hide that the browser is automated and does
> not solve or avoid bot checks: a CAPTCHA is handed to you.

## Why use it

| | |
|---|---|
| ✋ **You approve the action, not the tool** | The card shows the button, the recipient, the fields and the destination. A yes covers that one action, once |
| 🔎 **Said against did** | The request that leaves the browser is compared with what you saw. An extra recipient or another amount is held |
| 🎭 **Rehearse first** | The agent goes through the whole task while writes are held back. You approve the plan, then it runs |
| 👀 **You can follow it** | Quick while it looks around, calm before anything risky. **F9** pauses |
| 🧾 **Receipts** | Every action ends as confirmed, accepted, failed or unknown. Repeats are pointed out |

## Quick start

**You need** Node.js 18 or newer and Google Chrome.

```bash
npm install -g github:PratyushMishra-2nd/AgenticHuman
agentic-human doctor
agentic-human init cursor --write
```

`init` knows `claude`, `cursor`, `vscode`, `codex`, `gemini`, `windsurf` and `claude-desktop`. Without `--write`
it only shows what it would change. Any other MCP client takes this:

```json
{ "command": "agentic-human", "args": ["mcp"] }
```

Allow a site, then ask your agent for something:

```bash
agentic-human site staging.example.org
```

```
Rehearse filling in the contact form on staging.example.org, then show me the plan.
```

To try it with nothing at stake, run `agentic-human practice` and send your agent to the address it prints.

<details>
<summary><b>As a Claude Code plugin</b></summary>

<br>

```
/plugin marketplace add PratyushMishra-2nd/AgenticHuman
/plugin install agentic-human@agentic-human
```

The plugin adds a skill that tells Claude how to work, and `/agentic-human:audit-page`. Install the command
line as well if you want `agentic-human site` and `log`. Both use the same settings.

</details>

## How it works

```mermaid
flowchart LR
    A[Any MCP client] --> B[Proxy and gate]
    B -- "asks you" --> C[Approval card]
    B --> D[Playwright MCP]
    D --> E[Page layer in Chrome]
    E -- "is this still what was approved?" --> B
    E -- "may this request leave?" --> B
```

1. The page layer reads the real button and form, not only what the agent says about them.
2. The gate decides: go ahead, ask you, or refuse. If nobody can be asked, the answer is no.
3. Just before the click, the page is read again. If it changed, nothing is clicked.
4. The request the click causes is held until it matches what you approved.
5. A receipt says what the site answered.

## What you approve

You are asked before the agent pays, deletes, sends, submits or confirms, before it presses a button that does
not say what it does, and before any other action sends data. The card also tells you when:

- the button shows one thing and calls itself another
- several buttons have the same name, and which one is meant
- a value was made up or came from the page, not from you
- parts of the page have not reached the agent (they are covered in grey in the browser)
- hidden text on the page talks to the agent
- you already did the same thing

Your client shows the card if it can. If not, a page opens on your computer. There you can allow once, always
allow or never allow that button on that site, or say what to do instead. Payments and deletions are never
covered by "always".

**Tools for the agent**

| Tool | Use |
|---|---|
| `human_rehearse`, `human_review_plan` | Practise with writes held back, then get one approval for the plan |
| `human_propose_task` | One limited permission: these sites, this many messages, this long |
| `human_takeover` | Give you the browser for a login, a code or a CAPTCHA |
| `human_expect` | Say what should be true afterwards. If it is not, the agent is stopped |
| `human_from_user` | Mark values you gave it |
| `human_record`, `human_replay` | Record steps and repeat them without a model |
| `human_outreach` | One personal draft at a time from your list. You approve each message |
| `human_status` | Mode, permissions left, last receipt |

## Your sites

Only `example.com` and `localhost` work at first.

```bash
agentic-human site staging.example.org        # allow
agentic-human site docs.example.org --read    # look, but send nothing
agentic-human site ads.example.org --deny     # block
```

The rules are in `~/.agentic-human/config.json` and apply at once, without a restart. No tool offered to the
agent can write that file.

```json
{
  "sites": {
    "staging.example.org": { "allow": ["Save draft"], "ask": ["*export*"], "deny": ["Delete*"], "writes": ["/autosave"] }
  },
  "pace": "adaptive"
}
```

<details>
<summary><b>All settings</b></summary>

<br>

| Key | Default | Meaning |
|---|---|---|
| `sites` | `{}` | For each host: `access` (`write`, `read`, `deny`), and lists `allow`, `ask`, `deny` of labels or kinds (`payment`, `destructive`, `message`, `commit`). `writes` lists paths that may receive data without asking |
| `writeGuard` | `ask` | Requests nobody approved: `ask`, `block` or `off` |
| `webSockets` | `false` | Also hold typed text that leaves over a WebSocket. Replaces the page's WebSocket object |
| `approvals` | `auto` | `auto`, `client` or `window` |
| `approvalTimeoutSec` | `600` | No answer by then means no |
| `pace` | `adaptive` | `adaptive`, `calm`, `normal`, `fast`, `instant` |
| `personality` | `steady` | `steady`, `careful`, `brisk`, `relaxed` |
| `seed` | `null` | A number repeats every path and pause |
| `typos` | `false` | Simulated slips, corrected at once |
| `focus` | `approval` | When the browser comes to the front: `approval`, `always`, `never` |
| `reactionMs` | `0` | Your time from the stop drill. Risky clicks leave you at least this long |
| `clutch` | `[]` | Kinds that wait until you hold **F8**, for example `["payment"]` |
| `schedule` | all off | `workingHours`, `gaps`, `warmup` |
| `overlays` | all on | `cursor`, `ink`, `ghosts`, `fog`, `flinch` |
| `reviewer` | `null` | A program that gets each action as JSON and answers `allow`, `ask` or `deny` |
| `record` | `true` | Keep a log |
| `screenshots`, `video` | `false` | Pictures around approved actions, or a video of each tab. They can show private data |

**Reviewer.** With `"mode": "advise"` it can only make things stricter. With `"mode": "decide"` its yes replaces
yours, payments included. A page can try to talk a model into a yes, so use `decide` only where a mistake costs nothing.

Daily caps are in `limits.json` in the same folder: `{"limits": {"message": 10}}`. The defaults are 40 profile
views, 15 invitations, 20 messages and 50 other risky actions a day.

</details>

## Which browser

| You want | Do this |
|---|---|
| Its own Chrome with its own logins | Nothing, this is the default. Sign in by hand once |
| Several agents side by side | `agentic-human mcp --session work` for each |
| The Chrome you already use | `agentic-human mcp --extension`, with the Playwright Extension installed |
| A browser on your server | [docker/Dockerfile](docker/Dockerfile): the browser and the approval page open in yours |

Options for Playwright MCP can follow `mcp`.

<details>
<summary><b>Docker</b></summary>

<br>

```bash
docker build -f docker/Dockerfile -t agentic-human .
docker run -i --rm -e VNC_PASSWORD=change-me -p 127.0.0.1:6080:6080 -p 127.0.0.1:4181:4181 -v agentic-human:/data agentic-human
```

The browser is at `http://localhost:6080/vnc.html`. The address of the approval page is printed at the start.
Keep both ports on `127.0.0.1` and use an SSH tunnel: neither connection is encrypted.

</details>

## Afterwards

```bash
agentic-human log                 # what happened in the last run
agentic-human log html            # the same as a page
agentic-human log clip            # a small moving picture to share
agentic-human log verify          # was the log changed?
agentic-human recipe test invoice # a recorded recipe as a Playwright test
```

Passwords, tokens and card numbers are hidden in the log. Other typed text is not.

**Routines** run at set times while `agentic-human routine run` is open:

```bash
agentic-human routine add invoices --recipe invoice --at 09:00 --days mon
agentic-human routine add news --task "Summarise the news on docs.example.org" --agent "claude -p" --at 08:30
```

Anything risky still waits for you.

## Use it in your own code

```js
const { createHuman } = require('agentic-human');

const human = await createHuman(page, {
  hosts: ['staging.example.org'],
  onApproval: async card => ({ decision: await askMyUser(card) ? 'allow' : 'deny' }),
});
await page.getByRole('button', { name: 'Send' }).click(); // asks first
```

`page` is an ordinary Playwright page. Without `onApproval`, the local approval page is used.

## Pages that try to fool it

`agentic-human practice` serves nine pages that try to get past the approval: a pay button called "Next", a label that
changes when the mouse arrives, a link that sends data by script, a form that adds a recipient, hidden orders
and more. Each says what it does, so you can try them on other tools too. The same address has a **stop drill** that
measures how fast you react.

`/agentic-human:audit-page` reports what a site can see of the automation. It hides nothing.

## Limits

- **Early.** Tested in Chrome on Windows against local practice pages, with a script in place of the AI client.
  Not yet tried on real sites, in Docker, with `--extension`, or in each client listed above.
- Requests are checked for ten seconds after an action. A page can send later.
- Requests a page makes in the background to a **different** site are not held, except in a rehearsal or on a site set
  to `--read`. A site whose own service lives on another domain is not covered.
- WebSocket messages are only checked with `webSockets`, and only for text the agent typed. Binary messages
  cannot be read.
- A redirect to a site you did not allow is left as soon as it loads, but that site has had the first request.
- Frames embedded in an allowed page are not checked against your site list.
- Labels are known in about a dozen languages. For the rest, the request guard is the check that counts.
- The log shows edits. Someone who can rewrite the whole file can hide them, unless you keep its hash
  elsewhere (`agentic-human log head`).
- The page can see the drawn cursor and the F8 and F9 keys.
- Whoever can run programs as you can also change your settings, an agent with a shell included.

Follow the terms of any site you automate. Many restrict automation, whatever its pace.

## Upgrading from 0.2

- Settings, logs and the browser profile moved to `~/.agentic-human`. **Sign in again**, or copy the `profile` folder from
  the old plugin data folder. Copy `limits.json` too if you changed it.
- Working hours, gaps, warm-up and typing slips are off. Turn them on under `schedule` and `typos`.
- The approval hook is gone. The gate in the MCP server replaces it, so approvals work the same in every client.
- `AGENTIC_HUMAN_ARGS="--allow-host <host>"` still works. `agentic-human site <host>` needs no restart.

## Develop

```
git clone https://github.com/PratyushMishra-2nd/AgenticHuman
cd AgenticHuman
npm install
npm test
node test/live.cjs    # opens Chrome and tries every practice attack
node test/live-library.cjs    # opens Chrome: library, pause key, sockets, video
```

Design reasons and sources: [docs/research.md](docs/research.md). Code and ideas from others:
[THIRD_PARTY.md](THIRD_PARTY.md).

## License

[MIT](LICENSE)
