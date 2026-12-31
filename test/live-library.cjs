'use strict';
// The Node library in a real Chrome: pause key, video, sockets, fog, takeover. Local pages only.
//   node test/live-library.cjs     (add --headless to keep it off the screen)
const assert = require('node:assert');
const crypto = require('node:crypto'), fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const { createRequire } = require('node:module');
const { chromium } = createRequire(require.resolve('@playwright/mcp/package.json'))('playwright');
const { createHuman } = require('../scripts/index.cjs');
const { start } = require('../practice/server.cjs');

/** A chat page and the smallest server that can read what its socket sends. */
async function chat() {
  const got = [];
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    '<!doctype html><title>Chat</title><h1>Chat</h1><h2>Cancellation fee</h2><p>You pay 50.</p><input aria-label="Text"><button type="button" id="go">Refresh</button>' +
    '<script>const w=new WebSocket("ws://"+location.host);w.onopen=()=>{w.send("hello");document.title="ready"};go.onclick=()=>w.send(JSON.stringify({text:document.querySelector("input").value}))</script>'));
  server.on('upgrade', (req, socket) => {
    const key = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.on('error', () => {});
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    let data = Buffer.alloc(0);
    socket.on('data', d => {
      data = Buffer.concat([data, d]);
      while (data.length >= 6 && data.length >= 6 + (data[1] & 127)) { // short, masked messages only
        const n = data[1] & 127, mask = data.subarray(2, 6);
        if ((data[0] & 15) === 1) got.push(Buffer.from(data.subarray(6, 6 + n).map((b, i) => b ^ mask[i % 4])).toString());
        data = data.subarray(6 + n);
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://localhost:${server.address().port}`, got, close: () => { server.close(); server.closeAllConnections(); } };
}
const wait = ms => new Promise(r => setTimeout(r, ms));

async function main(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human library '));
  process.env.AGENTIC_HUMAN_HOME = dir;
  const site = await start(), talk = await chat();
  const browser = await chromium.launch({ channel: 'chrome', headless: args.includes('--headless') });
  const page = await browser.newPage();
  let cards = [], answers = [], onCard = null, failed = 0;
  const human = await createHuman(page, { dir, config: { pace: 'fast', webSockets: true, video: true, screenshots: true },
    onApproval: async card => { cards.push(card); await onCard?.(card); return { decision: answers.shift() || 'deny' }; } });
  const check = async (name, run) => {
    cards = []; answers = []; onCard = null;
    try { await run(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.stack).split('\n').slice(0, 8).join('\n     ')}`); }
  };
  const button = name => page.getByRole('button', { name });

  await check('a no stops the click, a yes sends once, pictures are kept', async () => {
    await page.goto(`${site.url}/mail`);
    await page.getByLabel('To').fill('ann@example.test');
    await page.getByLabel('Message').fill('Hello there');
    await assert.rejects(button('Send').click(), /said no/);
    assert.equal(site.received.length, 0);
    answers = ['allow'];
    await button('Send').click();
    assert.equal(site.received.length, 1);
    assert.equal(human.gate.last.status, 'accepted');
    assert.ok(human.gate.last.shots.length === 2 && human.gate.last.shots.every(f => fs.existsSync(f)));
  });

  await check('F9 holds the agent and lets it go on', async () => {
    await page.goto(`${site.url}/mail`);
    const cdp = await page.context().newCDPSession(page);
    const f9 = async () => { for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'F9', code: 'F9', windowsVirtualKeyCode: 120 }); await wait(200); };
    await f9();
    let done = false;
    const typing = page.getByLabel('Subject').fill('Later').then(() => { done = true; });
    await wait(1200);
    assert.equal(done, false);
    await f9();
    await typing;
    assert.equal(await page.getByLabel('Subject').inputValue(), 'Later');
    await assert.rejects(page.keyboard.press('F9'), /belong to the user/);
  });

  await check('typed text does not leave over a socket without a yes', async () => {
    await page.goto(talk.url);
    await page.waitForFunction(() => document.title === 'ready');
    await page.getByLabel('Text').fill('see you at nine');
    await button('Refresh').click();
    await wait(400);
    assert.deepEqual(talk.got, ['hello']);
    answers = ['allow'];
    await button('Refresh').click();
    await wait(400);
    assert.equal(talk.got.length, 2);
  });

  await check('unread parts are covered while you decide, and uncovered after', async () => {
    await page.goto(talk.url);
    await page.evaluate(() => { const b = document.createElement('button'); b.textContent = 'Accept'; document.body.append(b); });
    human.gate.received('Chat');
    let covers = -1;
    const count = () => page.evaluate(() => document.querySelectorAll('.__agentic_human_fog').length);
    onCard = async () => { covers = await count(); };
    await assert.rejects(button('Accept').click(), /said no/);
    assert.deepEqual([covers, await count(), cards[0].unread], [1, 0, 1]);
  });

  await check('takeover shows whose turn it is', async () => {
    let badge = '';
    onCard = async () => { badge = await page.locator('#__agentic_human_badge').textContent(); };
    answers = ['allow'];
    assert.equal((await human.takeover('log in')).ok, true);
    assert.match(badge, /Your turn: log in/);
  });

  await check('the video is on disk', async () => {
    await page.screencast.stop();
    const folder = path.join(dir, 'log', 'video');
    assert.ok(fs.readdirSync(folder).some(f => fs.statSync(path.join(folder, f)).size > 1000));
  });

  await browser.close();
  human.close();
  talk.close();
  await site.close();
  console.log(`${failed ? `\n${failed} failed` : '\nAll passed'}. Files: ${dir}`);
  process.exit(failed ? 1 : 0);
}
main(process.argv.slice(2)).catch(e => { console.error(e); process.exit(1); });
