
# AgenticHuman

**Rehearse, approve, perform.**

Your AI agent practises in a real browser, shows you exactly what it would send,  
then does it in front of you once you say yes. Works with any MCP client.

**Safety-first by default. Optional automation mode for when you need speed.**

Quick start · What you approve · Your sites · Library · Automation mode · Limits

This is a safety aid, not a security boundary. In default mode it does not hide that the browser is automated and does not solve or avoid bot checks: a CAPTCHA is handed to you. An optional `automationMode` adds stealth evasions and third-party CAPTCHA solving for users who accept the trade-off.

## Why use it

✋ **You approve the action, not the tool** | The card shows the button, the recipient, the fields and the destination. A yes covers that one action, once  
---|---  
🔎 **Said against did** | The request that leaves the browser is compared with what you saw. An extra recipient or another amount is held  
🎭 **Rehearse first** | The agent goes through the whole task while writes are held back. You approve the plan, then it runs  
👀 **You can follow it** | Quick while it looks around, calm before anything risky. **F9** pauses  
🧾 **Receipts** | Every action ends as confirmed, accepted, failed or unknown. Repeats are pointed out  
🤖 **Optional automation mode** | Stealth evasions and CAPTCHA solving, gated behind a config flag. The approval gate still applies to risky actions  

## Quick start

**You need** Node.js 18 or newer and Google Chrome.

    npm install -g github:PratyushMishra-2nd/AgenticHuman
    agentic-human doctor
    agentic-human init cursor --write

`init` knows `claude`, `cursor`, `vscode`, `codex`, `gemini`, `windsurf` and `claude-desktop`. Without `--write` it only shows what it would change. Any other MCP client takes this:

    { "command": "agentic-human", "args": ["mcp"] }

Allow a site, then ask your agent for something:

    agentic-human site staging.example.org

    Rehearse filling in the contact form on staging.example.org, then show me the plan.

To try it with nothing at stake, run `agentic-human practice` and send your agent to the address it prints.

**As a Claude Code plugin**

    /plugin marketplace add PratyushMishra-2nd/AgenticHuman
    /plugin install agentic-human@agentic-human

The plugin adds a skill that tells Claude how to work, and `/agentic-human:audit-page`. Install the command line as well if you want `agentic-human site` and `log`. Both use the same settings.

## How it works

Loading

    flowchart LR
        A[Any MCP client] --> B[Proxy and gate]
        B -- "asks you" --> C[Approval card]
        B --> D[Playwright MCP]
        D --> E[Page layer in Chrome]
        E -- "is this still what was approved?" --> B
        E -- "may this request leave?" --> B

  1. The page layer reads the real button and form, not only what the agent says about them.
  2. The gate decides: go ahead, ask you, or refuse. If nobody can be asked, the answer is no.
  3. Just before the click, the page is read again. If it changed, nothing is clicked.
  4. The request the click causes is held until it matches what you approved.
  5. A receipt says what the site answered.

**Automation mode** (opt-in) layers two additional modules on top of this pipeline:

  * `scripts/stealth-server.cjs` starts the same Playwright MCP with a browser from `src/stealth`.
  * `human_takeover` lets a CAPTCHA provider try before it asks you.

The approval gate is **not** removed in automation mode. Payments, deletions, messages and commits still require your yes. Stealth and CAPTCHA solving only affect how the browser presents itself and how challenges are handled.

## What you approve

You are asked before the agent pays, deletes, sends, submits or confirms, before it presses a button that does not say what it does, and before any other action sends data. The card also tells you when:

  * the button shows one thing and calls itself another
  * several buttons have the same name, and which one is meant
  * a value was made up or came from the page, not from you
  * parts of the page have not reached the agent (they are covered in grey in the browser)
  * hidden text on the page talks to the agent
  * you already did the same thing

Your client shows the card if it can. If not, a page opens on your computer. There you can allow once, always allow or never allow that button on that site, or say what to do instead. Payments and deletions are never covered by "always".

**Tools for the agent**

Tool | Use  
---|---  
`human_rehearse`, `human_review_plan` | Practise with writes held back, then get one approval for the plan  
`human_propose_task` | One limited permission: these sites, this many messages, this long  
`human_takeover` | Give you the browser for a login, a code or a CAPTCHA  
`human_expect` | Say what should be true afterwards. If it is not, the agent is stopped  
`human_from_user` | Mark values you gave it  
`human_record`, `human_replay` | Record steps and repeat them without a model  
`human_outreach` | One personal draft at a time from your list. You approve each message  
`human_status` | Mode, permissions left, last receipt  

## Your sites

Only `example.com` and `localhost` work at first.

    agentic-human site staging.example.org        # allow
    agentic-human site docs.example.org --read    # look, but send nothing
    agentic-human site ads.example.org --deny     # block

The rules are in `~/.agentic-human/config.json` and apply at once, without a restart. No tool offered to the agent can write that file.

    {
      "sites": {
        "staging.example.org": { "allow": ["Save draft"], "ask": ["*export*"], "deny": ["Delete*"], "writes": ["/autosave"] }
      },
      "pace": "adaptive",
      "automationMode": false
    }

**All settings**

Key | Default | Meaning  
---|---|---  
`sites` | `{}` | For each host: `access` (`write`, `read`, `deny`), and lists `allow`, `ask`, `deny` of labels or kinds (`payment`, `destructive`, `message`, `commit`). `writes` lists paths that may receive data without asking  
`writeGuard` | `ask` | Requests nobody approved: `ask`, `block` or `off`  
`webSockets` | `false` | Also hold typed text that leaves over a WebSocket. Replaces the page's WebSocket object  
`approvals` | `auto` | `auto`, `client` or `window`  
`approvalTimeoutSec` | `600` | No answer by then means no  
`pace` | `adaptive` | `adaptive`, `calm`, `normal`, `fast`, `instant`  
`personality` | `steady` | `steady`, `careful`, `brisk`, `relaxed`  
`seed` | `null` | A number repeats every path and pause  
`typos` | `false` | Simulated slips, corrected at once  
`focus` | `approval` | When the browser comes to the front: `approval`, `always`, `never`  
`reactionMs` | `0` | Your time from the stop drill. Risky clicks leave you at least this long  
`clutch` | `[]` | Kinds that wait until you hold **F8**, for example `["payment"]`  
`schedule` | all off | `workingHours`, `gaps`, `warmup`  
`overlays` | all on | `cursor`, `ink`, `ghosts`, `fog`, `flinch`  
`reviewer` | `null` | A program that gets each action as JSON and answers `allow`, `ask` or `deny`  
`record` | `true` | Keep a log  
`screenshots`, `video` | `false` | Pictures around approved actions, or a video of each tab. They can show private data  
`automationMode` | `false` | Enable stealth browser + automatic CAPTCHA solving. See **Automation mode** below  
`captchaProvider` | `"none"` | `2captcha`, `capsolver`, `anticaptcha`, or `none`  
`captchaApiKey` | `""` | API key for the chosen provider. Or set the `CAPTCHA_API_KEY` environment variable  
`proxy` | `null` | `{ "server", "username", "password" }`. Automation mode only  
`headless` | `"new"` | `"new"`, `"true"` or `"false"`. Automation mode only. **Only `"false"` shows a window you can take over**  

**Reviewer.** With `"mode": "advise"` it can only make things stricter. With `"mode": "decide"` its yes replaces yours, payments included. A page can try to talk a model into a yes, so use `decide` only where a mistake costs nothing.

Daily caps are in `limits.json` in the same folder: `{"limits": {"message": 10}}`. The defaults are 40 profile views, 15 invitations, 20 messages and 50 other risky actions a day.

## Automation mode

**Off by default.** Turn it on, then restart your client:

    agentic-human config set automationMode true
    agentic-human config set headless false
    agentic-human config set captchaProvider capsolver
    agentic-human config set captchaApiKey <key>
    agentic-human doctor --verbose

The stealth browser is Playwright's own Chromium, not your Chrome, and needs Node.js 20 or newer. If `doctor --verbose` says it is missing, run `npx playwright install chromium` in the agentic-human folder.

> **Before you turn it on:** a CAPTCHA provider charges for each solve, and is sent the full address of the page and its site key. Many sites forbid automation or CAPTCHA solving. Follow the terms of each site you use it on.

### What it enables

  * **Stealth launcher.** `playwright-extra` and `puppeteer-extra-plugin-stealth` hide common signs of automation, such as `navigator.webdriver`.
  * **CAPTCHA solver.** When the agent calls `human_takeover` with `captcha: true`, your provider tries first. It covers reCAPTCHA v2, Cloudflare Turnstile widgets, and hCaptcha if your provider still offers it.

### What it does not do

  * **It does not get past the approval gate. It makes it stricter.** Payments, deletions, messages and commits each get their own card. "Always allow", site `allow` rules, a reviewer's yes, `human_propose_task` and an approved rehearsal do not cover them. Your own `writes` paths and `writeGuard: "off"` still let through background requests that no risky action caused.
  * **It does not tell the page that a CAPTCHA is solved without asking you.** Many sites submit the form at that moment, so you get a card with the form first. A no means the page is not told.
  * **It does not solve reCAPTCHA v3 or Enterprise**, or Cloudflare's full-page check.
  * **It does not log you in.** Logins and codes are still yours.
  * **It guarantees nothing.** Sites also look at your address, TLS and behaviour.

### When solving does not work

You get the browser through `human_takeover`, as in the default mode, and the reason is in the log. This happens when no provider or key is set, no CAPTCHA is found, the kind is not supported, the provider fails, the page changes, or the token is older than 110 seconds by the time you approve. Nothing is solved during a rehearsal.

With `headless` at `"new"` or `"true"` there is no window, so you cannot do the step yourself. Use `"false"` unless nobody needs to step in.

### Settings

Key | Default | Environment variable
---|---|---
`automationMode` | `false` |
`captchaProvider` | `"none"` | `CAPTCHA_PROVIDER`
`captchaApiKey` | `""` | `CAPTCHA_API_KEY`
`proxy` | `null` | `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD`
`headless` | `"new"` | `HEADLESS`

A variable counts only where the file has the default, and only in automation mode. `.env.example` lists them. No `.env` file is read on its own: set the variables in your client's settings. A key given to `config set` can stay in your shell history.

### Good to know

  * Each start has an **empty profile**. Logins are not kept, unlike in the default mode.
  * `--session`, `--headless` and other browser options after `mcp` have no effect. `--proxy-server` stops the start, so that your address is not shown by mistake.
  * With `--extension` or `--cdp-endpoint` your own browser is used as it is. Only the CAPTCHA solver applies.
  * The Docker image does not include the Chromium it needs.

### Logging

Each attempt is one `captcha` line with `timestamp`, `type`, `provider`, `result` and, if it failed, `reason`. Keys, proxy passwords and tokens are not logged.

## Which browser

You want | Do this  
---|---  
Its own Chrome with its own logins | Nothing, this is the default. Sign in by hand once  
Several agents side by side | `agentic-human mcp --session work` for each  
The Chrome you already use | `agentic-human mcp --extension`, with the Playwright Extension installed  
A browser on your server | docker/Dockerfile: the browser and the approval page open in yours  

Options for Playwright MCP can follow `mcp`.

**Docker**

    docker build -f docker/Dockerfile -t agentic-human .
    docker run -i --rm -e VNC_PASSWORD=change-me -p 127.0.0.1:6080:6080 -p 127.0.0.1:4181:4181 -v agentic-human:/data agentic-human

The browser is at `http://localhost:6080/vnc.html`. The address of the approval page is printed at the start. Keep both ports on `127.0.0.1` and use an SSH tunnel: neither connection is encrypted.

## Afterwards

    agentic-human log                 # what happened in the last run
    agentic-human log html            # the same as a page
    agentic-human log clip            # a small moving picture to share
    agentic-human log verify          # was the log changed?
    agentic-human recipe test invoice # a recorded recipe as a Playwright test

Passwords, tokens and card numbers are hidden in the log. Other typed text is not.

**Routines** run at set times while `agentic-human routine run` is open:

    agentic-human routine add invoices --recipe invoice --at 09:00 --days mon
    agentic-human routine add news --task "Summarise the news on docs.example.org" --agent "claude -p" --at 08:30

Anything risky still waits for you.

## Use it in your own code

    const { createHuman } = require('agentic-human');

    const human = await createHuman(page, {
      hosts: ['staging.example.org'],
      onApproval: async card => ({ decision: await askMyUser(card) ? 'allow' : 'deny' }),
    });
    await page.getByRole('button', { name: 'Send' }).click(); // asks first

`page` is an ordinary Playwright page. Without `onApproval`, the local approval page is used.

For automation mode, take `page` from `launchStealthBrowser()`, which this package also exports, pass `config: { automationMode: true, captchaProvider: 'capsolver', captchaApiKey: process.env.CAPTCHA_API_KEY }`, and call `human.takeover('CAPTCHA', { captcha: true })`.

## Pages that try to fool it

`agentic-human practice` serves nine pages that try to get past the approval: a pay button called "Next", a label that changes when the mouse arrives, a link that sends data by script, a form that adds a recipient, hidden orders and more. Each says what it does, so you can try them on other tools too. The same address has a **stop drill** that measures how fast you react.

`/agentic-human:audit-page` reports what a site can see of the automation. In default mode it hides nothing. In automation mode it runs the same checks. Stealth can hide some signs from it, as it does from a site.

## Limits

  * **Early.** Tested in Chrome on Windows against local practice pages, with a script in place of the AI client. Not yet tried on real sites, in Docker, with `--extension`, or in each client listed above.
  * **Stealth is not invisibility.** Stealth plugins handle JavaScript fingerprint signals only. TLS fingerprints, IP reputation and behavioral scoring are separate layers. Residential proxies are not included.
  * **CAPTCHA solving has a cost.** Third-party solving services charge per solve. Budget accordingly.
  * **Automation mode is not a license to ignore terms.** Follow the terms of any site you automate. Many restrict automation, whatever its pace.
  * Requests are checked for ten seconds after an action. A page can send later.
  * Requests a page makes in the background to a **different** site are not held, except in a rehearsal or on a site set to `--read`. A site whose own service lives on another domain is not covered.
  * WebSocket messages are only checked with `webSockets`, and only for text the agent typed. Binary messages cannot be read.
  * A redirect to a site you did not allow is left as soon as it loads, but that site has had the first request.
  * Frames embedded in an allowed page are not checked against your site list.
  * Labels are known in about a dozen languages. For the rest, the request guard is the check that counts.
  * The log shows edits. Someone who can rewrite the whole file can hide them, unless you keep its hash elsewhere (`agentic-human log head`).
  * The page can see the drawn cursor and the F8 and F9 keys.
  * Whoever can run programs as you can also change your settings, an agent with a shell included.

## Upgrading from 0.2

  * Settings, logs and the browser profile moved to `~/.agentic-human`. **Sign in again**, or copy the `profile` folder from the old plugin data folder. Copy `limits.json` too if you changed it.
  * Working hours, gaps, warm-up and typing slips are off. Turn them on under `schedule` and `typos`.
  * The approval hook is gone. The gate in the MCP server replaces it, so approvals work the same in every client.
  * `AGENTIC_HUMAN_ARGS="--allow-host <host>"` still works. `agentic-human site <host>` needs no restart.
  * **New**: `automationMode`, `captchaProvider`, `captchaApiKey`, `proxy` and `headless`. Automation mode is off by default. In every mode, CAPTCHA fields and unbroken values of 200 characters or more are now hidden on cards and in the log.

## Develop

    git clone https://github.com/PratyushMishra-2nd/AgenticHuman
    cd AgenticHuman
    npm install
    npm test
    node test/live.cjs    # opens Chrome and tries every practice attack
    node test/live-library.cjs    # opens Chrome: library, pause key, sockets, video
    node test/live-automation.cjs    # opens the stealth Chromium on local pages, with a stand-in CAPTCHA provider

Design reasons and sources: docs/research.md. Code and ideas from others: THIRD_PARTY.md.

## License

MIT
