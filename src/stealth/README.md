# browser-stealth

Optional browser stealth and CAPTCHA solving for Playwright. It sends no messages or content and does not submit forms itself (a site's own CAPTCHA callback may, see below). Use it only on sites you are permitted to automate.

## Setup

Needs Node 20 or later.

```bash
npm install
npx playwright install chromium   # skip if Chromium build 1255 is already installed
cp .env.example .env              # then fill in values
npm test
```

`playwright` is pinned to `~1.65.2` (Chromium 1255). The module does not load `.env` itself: run `node --env-file=.env app.js` (Node 20.6+) or export the variables.

## Basic usage

```js
const { launchStealthBrowser, detectCaptcha, solveCaptcha } = require('./browser-stealth/src');
(async () => {
  const { browser, page } = await launchStealthBrowser();
  await page.goto('https://www.google.com/recaptcha/api2/demo');
  await page.waitForSelector('.g-recaptcha iframe');
  console.log(await detectCaptcha(page)); // { type, siteKey, pageUrl, elementSelector }
  const result = await solveCaptcha({ page }); // reads CAPTCHA_PROVIDER / CAPTCHA_API_KEY
  console.log(result.ok ? `solved ${result.type}` : result.reason);
  await browser.close();
})();
```

## `launchStealthBrowser(options)`

Returns `{ browser, context, page }`. It does not navigate anywhere.

| Option | Default | Notes |
|---|---|---|
| `stealth` | `true` | Apply the stealth plugin |
| `container` | `false` | Add `--no-sandbox` (needed when running as root on Linux) |
| `headless` | `HEADLESS`, else `'new'` | `'new'`, `'true'` or `'false'` |
| `viewport` | 1920x1080 | |
| `executablePath` | | Use a specific Chromium binary |
| `proxy` | `PROXY_*` variables | `{ server, username, password }`; `null` forces a direct connection |
| `userAgent` | matches the browser version | |
| `locale` | `'en-US'` | |
| `timezoneId` | system | For example `'Asia/Kolkata'` |
| `storageState` | | Restore a session saved with `context.storageState()` |
| `contextOptions` | | Any other Playwright context option |
| `captureCallbacks` | `true` | Record `render()` callbacks so the solver can call them |

## `detectCaptcha(page)`

Searches the page and its frames. Returns `{ type, siteKey, pageUrl }`, plus `frameUrl`, `elementSelector`, `callbackName` or `unsupported` when they apply. `type` is `'recaptcha'`, `'recaptcha-invisible'`, `'hcaptcha'`, `'turnstile'` or `null`.

## `solveCaptcha(options)`

| Option | Default |
|---|---|
| `page` | required |
| `provider` | `CAPTCHA_PROVIDER`: `2captcha`, `capsolver`, `anticaptcha` |
| `apiKey` | `CAPTCHA_API_KEY` |
| `timeoutMs` | `120000` |
| `pollIntervalMs` | `3000` |
| `triggerCallback` | `true` |
| `logger` | writes to `console.info` |
| `baseUrl` | the provider's API (the key is sent here, so only set it for testing) |

Success: `{ ok: true, type, token, callbackInvoked }`. Failure: `{ ok: false, reason, detail? }`.

| `reason` | Meaning |
|---|---|
| `not-configured`, `unknown-provider` | Provider or key missing or misspelled |
| `not-found`, `no-sitekey` | No widget, or no sitekey on it |
| `unsupported-variant` | `detail` is `recaptcha-v3` or `recaptcha-enterprise` |
| `timeout`, `request-failed` | Provider too slow or unreachable |
| `page-changed` | The page navigated while solving |
| `injection-target-not-found` | No response field and no callback |
| `page-error` | Playwright failed; see `detail` |
| `ERROR_...` | The provider's own error code |

After injecting the token the solver calls the widget's callback (`data-callback`, or one passed to `render()`). **Many sites submit the form from that callback.** Pass `triggerCallback: false` to prevent it. When no callback is found, a `captcha-solved` event is dispatched on the widget.

## Tests

`npm test` needs no keys and no network. If `CAPTCHA_PROVIDER` and `CAPTCHA_API_KEY` are set, it also runs one live solve, which spends provider credit.

## Limitations

- **reCAPTCHA v3 and Enterprise** are not solved.
- **hCaptcha** is no longer listed in the three providers' public docs, so expect their error code.
- **Turnstile** `data-action` / `data-cdata` are not sent to the provider, and Cloudflare's full-page challenges are not solved.
- **`getResponse()`:** after solving, reCAPTCHA's returns the new token but Turnstile's and hCaptcha's do not. Sites that read the token that way will not accept it unless their callback passes it on.
- **Popups** opened with `window.open` get no stealth evasions on their first page, and with `headless: 'true'` they identify as headless. Pages from `context.newPage()` are fine.
- **Callbacks** passed to `render()` are only captured in browsers from `launchStealthBrowser`. Capturing them makes `'grecaptcha' in window` and `'hcaptcha' in window` true before those scripts load; `captureCallbacks: false` turns it off.
- **Proxies:** the provider solves from its own address, not yours. Chromium does not support SOCKS proxies with a password.
- **Shadow DOM:** widgets inside one are not detected.
- **Stealth** reduces common automation signals; it does not make a browser undetectable. The plugin reports a Mac-style WebGL vendor (`Intel Inc.`) even with a Windows user agent.
