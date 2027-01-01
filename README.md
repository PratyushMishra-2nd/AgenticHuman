<div align="center">

# AgenticHuman

**Rehearse, approve, perform.**

Your AI agent practises in a real browser, shows you exactly what it would send,<br>
then does it in front of you once you say yes.

![Version 0.4.0](https://img.shields.io/badge/version-0.4.0-blue)
![Status: early](https://img.shields.io/badge/status-early-orange)
![Any MCP client](https://img.shields.io/badge/MCP-any%20client-8A63D2)
![Node 20 or newer](https://img.shields.io/badge/node-%3E%3D20-339933)
[![MIT licence](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[Quick start](#quick-start) · [What you approve](#what-you-approve) · [Your sites](#your-sites) · [Automation mode](#automation-mode) · [Library](#use-it-in-your-own-code) · [Limits](#limits)

<img src="docs/images/practice-form.png" width="624" alt="A local practice form filled in by the agent, with its blue cursor on the Send button">

</div>

> [!IMPORTANT]
> This is a safety aid, not a security boundary. By default it does not hide that the browser is automated, and
> it hands every CAPTCHA to you. [Automation mode](#automation-mode) changes both, and is off until you turn it on.

## Why use it

| | |
|---|---|
| ✋ **You approve the action, not the tool** | The card shows the button, the recipient, the fields and the destination. A yes covers that one action, once |
| 🔎 **Said against did** | The request that leaves the browser is compared with what you saw. An extra recipient or another amount is held |
| 🎭 **Rehearse first** | The agent goes through the whole task while writes are held back. You approve the plan, then it runs |
| 👀 **You can follow it** | Quick while it looks around, calm before anything risky. **F9** pauses |
| 🧾 **Receipts** | Every action ends as confirmed, accepted, failed or unknown. Repeats are pointed out |

## Quick start

**You need** Node.js 20 or newer and Google Chrome.

```bash
npm install -g github:PratyushMishra-2nd/AgenticHuman
agentic-human doctor
agentic-human init cursor --write
```

`init` knows `claude`, `cursor`, `vscode`, `codex`, `gemini`, `windsurf` and `claude-desktop`. Any other MCP client
takes this:

```json
{ "command": "agentic-human", "args": ["mcp"] }
```

Allow a site:

```bash
agentic-human site staging.example.org
```

Then ask your agent for something:

```text
Rehearse filling in the contact form on staging.example.org, then show me the plan.
```

**Nothing at stake:** run `agentic-human practice` and send your agent to the address it prints. Its pages try to get
past the approval, with a pay button called "Next", a form that adds a recipient, hidden orders and more.

<details>
<summary><b>As a Claude Code plugin</b></summary>

<br>

```text
/plugin marketplace add PratyushMishra-2nd/AgenticHuman
/plugin install agentic-human@agentic-human
```

This adds a skill that tells Claude how to work, and `/agentic-human:audit-page`, which reports what a site can see of
the automation. Install the command line as well for `agentic-human site` and `log`. Both use the same settings.

</details>

## How it works

```mermaid
flowchart LR
    A[Any MCP client] --> B[Proxy and gate]
    B -- "asks you" --> C[Approval card]
    B --> D[Playwright MCP]
    D --> E[Page layer in the browser]
    E -- "is this still what was approved?" --> B
    E -- "may this request leave?" --> B
```

1. The page layer reads the real button and form, not only what the agent says about them.
2. The gate decides: go ahead, ask you, or refuse. If nobody can be asked, the answer is no.
3. Just before the click, the page is read again. If it changed, nothing is clicked.
4. The request the click causes is held until it matches what you approved.
5. A receipt says what the site answered.

## What you approve

You are asked before the agent pays, deletes, sends, submits or confirms, before it presses a button that does not say
what it does, and before any other action sends data. The card also warns you when:

- the button shows one thing and calls itself another, or several buttons have the same name
- a value did not come from you
- parts of the page have not reached the agent, or hidden text on it talks to the agent
- you already did the same thing

Your client shows the card if it can. If not, a page opens on your computer, where you can also choose "always" or
"never" for that button on that site. "Always" never covers payments and deletions.

<details>
<summary><b>Tools for the agent</b></summary>

<br>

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

</details>

## Your sites

Only `example.com` and `localhost` work at first.

```bash
agentic-human site staging.example.org        # allow
agentic-human site docs.example.org --read    # look, but send nothing
agentic-human site ads.example.org --deny     # block
```

The rules are in `~/.agentic-human/config.json` and apply at once. No tool offered to the agent can write that file.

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
| `reactionMs` | `0` | Your time from the stop drill on the practice pages. Risky clicks leave you at least this long |
| `clutch` | `[]` | Kinds that wait until you hold **F8**, for example `["payment"]` |
| `schedule` | all off | `workingHours`, `gaps`, `warmup` |
| `overlays` | all on | `cursor`, `ink`, `ghosts`, `fog`, `flinch` |
| `reviewer` | `null` | A program that gets each action as JSON and answers `allow`, `ask` or `deny` |
| `record` | `true` | Keep a log |
| `screenshots`, `video` | `false` | Pictures around approved actions, or a video of each tab. They can show private data |

The keys for automation mode are [listed there](#automation-mode).

**Reviewer.** With `"mode": "advise"` it can only make things stricter. With `"mode": "decide"` its yes replaces yours,
payments included. A page can try to talk a model into a yes, so use `decide` only where a mistake costs nothing.

**Daily caps** are in `limits.json` in the same folder: `{"limits": {"message": 10}}`. The defaults are 40 profile
views, 15 invitations, 20 messages and 50 other risky actions.

</details>

## Automation mode

**Off by default.** It starts a stealth browser that hides common signs of automation, and lets a paid service try a
CAPTCHA before you are asked.

> [!WARNING]
> The service charges for each solve, and is sent the address of the page, without anything after a `?` or `#`. Many sites forbid automation or CAPTCHA
> solving. Follow the terms of each site you use it on.

Its packages are not part of the normal install. Add them first:

```bash
npm install -g "axios@^1.23.0" "playwright@~1.65.2" "playwright-extra@^4.3.6" "puppeteer-extra-plugin-stealth@^2.11.2"
```

```bash
agentic-human config set automationMode true
agentic-human config set headless false
agentic-human config set captchaProvider capsolver
agentic-human config set captchaApiKey <key>
agentic-human doctor --verbose
```

Then restart your client. This mode needs Playwright's own Chromium. If `doctor` says Chromium
is missing, run `npx playwright@1.65.2 install chromium`.

**The approval gate gets stricter, not weaker**

- Every payment, deletion, message and commit gets its own card. "Always", site rules, a reviewer, a task permission or
  an approved rehearsal do not cover them.
- Many sites submit the form as soon as they are told a CAPTCHA is solved, so you are asked before that too.

**What it does not do**

- It does not solve reCAPTCHA v3 or Enterprise, or Cloudflare's full-page check. It covers reCAPTCHA v2, Turnstile
  widgets, and hCaptcha if your provider offers it.
- It does not log you in, and logins are not kept between starts.
- It guarantees nothing. Sites also look at your address, TLS and behaviour.

**When solving fails** or is not set up, you get the browser through `human_takeover`, and the log says why. That needs
a window, so keep `headless` at `"false"`.

<details>
<summary><b>Settings and details</b></summary>

<br>

| Key | Default | Values | Environment variable |
|---|---|---|---|
| `automationMode` | `false` | `true`, `false` | |
| `captchaProvider` | `"none"` | `"2captcha"`, `"capsolver"`, `"anticaptcha"`, `"none"` | `CAPTCHA_PROVIDER` |
| `captchaApiKey` | `""` | | `CAPTCHA_API_KEY` |
| `captchaDailyLimit` | `10` | Paid attempts a day, all sessions together. After that you are asked. `0` means none | |
| `proxy` | `null` | `{ "server", "username", "password" }` | `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD` |
| `headless` | `"new"` | `"new"`, `"true"`, `"false"` | `HEADLESS` |

- A variable counts only where the file has the default. Set it in your client's settings: no `.env` file is read.
  [.env.example](.env.example) lists them all.
- A CAPTCHA inside a frame from a site you did not allow is left to you, and so is one on a `--read` site.
- A key given to `config set` can stay in your shell history. The variable avoids that.
- The agent asks for a solve by calling `human_takeover` with `captcha: true`. Nothing is solved in a rehearsal.
- A token older than 110 seconds when you approve is not used. You get the browser instead.
- Each attempt is one line in the log, without keys, proxy passwords or tokens.
- `writes` paths and `writeGuard: "off"` still let through background requests that no risky action caused.
- `--session`, `--headless` and other browser options after `mcp` have no effect. `--proxy-server` stops the start, so
  that your address is not shown by mistake.
- With `--extension` or `--cdp-endpoint`, your own browser is used as it is. Only the CAPTCHA solver applies.
- A Claude Code plugin cannot load the packages. Set up the npm install as the MCP server instead.
- The Docker image does not include the packages or the Chromium this mode needs.

</details>

## Which browser

| You want | Do this |
|---|---|
| Its own Chrome with its own logins | Nothing, this is the default. Sign in by hand once |
| Several agents side by side | `agentic-human mcp --session work` for each |
| The Chrome you already use | `agentic-human mcp --extension`, with the Playwright Extension installed |
| A browser on your server | [docker/Dockerfile](docker/Dockerfile): the browser and the approval page open in yours |

<details>
<summary><b>Docker</b></summary>

<br>

```bash
docker build -f docker/Dockerfile -t agentic-human .
docker run -i --rm -e VNC_PASSWORD=change-me -p 127.0.0.1:6080:6080 -p 127.0.0.1:4181:4181 -v agentic-human:/data agentic-human
```

The browser is at `http://localhost:6080/vnc.html`. The address of the approval page is printed at the start. Keep both
ports on `127.0.0.1` and use an SSH tunnel: neither connection is encrypted.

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

<details>
<summary><b>Routines at set times</b></summary>

<br>

They run while `agentic-human routine run` is open. Anything risky still waits for you.

```bash
agentic-human routine add invoices --recipe invoice --at 09:00 --days mon
agentic-human routine add news --task "Summarise the news on docs.example.org" --agent "claude -p" --at 08:30
```

</details>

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

<details>
<summary><b>With automation mode</b></summary>

<br>

```js
const { createHuman, launchStealthBrowser } = require('agentic-human');

const { page } = await launchStealthBrowser({ headless: 'false' });
const human = await createHuman(page, {
  hosts: ['staging.example.org'],
  config: { automationMode: true, captchaProvider: 'capsolver', captchaApiKey: process.env.CAPTCHA_API_KEY },
});
await human.takeover('Solve the CAPTCHA', { captcha: true });
```

</details>

## Limits

- **Early.** Tested on Windows against local practice pages, with scripts in place of the AI client and the CAPTCHA
  provider. Not yet tried on real sites, in Docker, with `--extension`, or in each client listed above.
- **Requests** are checked for ten seconds after an action. A page can send later.
- **Background requests to a different site** are not held, except in a rehearsal or on a `--read` site.
- **Whoever can run programs as you** can also change your settings, an agent with a shell included.

<details>
<summary><b>More limits</b></summary>

<br>

- WebSocket messages are only checked with `webSockets`, and only for text the agent typed. Binary messages cannot be read.
- A redirect to a site you did not allow is left as soon as it loads, but that site has had the first request.
- Frames embedded in an allowed page are not checked against your site list.
- Labels are known in about a dozen languages. For the rest, the request guard is the check that counts.
- The log shows edits. Someone who can rewrite the whole file can hide them, unless you keep its hash elsewhere
  (`agentic-human log head`).
- The page can see the drawn cursor and the F8 and F9 keys.

</details>

## Develop

```bash
git clone https://github.com/PratyushMishra-2nd/AgenticHuman
cd AgenticHuman
npm install
npm test
```

`test/live.cjs`, `test/live-library.cjs` and `test/live-automation.cjs` open a real browser on local pages. Run them
with `node`.

Design reasons and sources: [docs/research.md](docs/research.md). Code and ideas from others:
[THIRD_PARTY.md](THIRD_PARTY.md).

## License

[MIT](LICENSE)
