'use strict';
// The user's side: a small page on this computer with the open question, pause and
// stop. It is outside the browser the agent drives, so no web page can draw over
// it or press its buttons. The address holds a secret that is never given to the agent.
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>AgenticHuman</title><style>
:root{color-scheme:light dark;--line:#8885;--bad:#c62828;--ok:#1565c0}
body{font:16px/1.5 system-ui,sans-serif;max-width:42rem;margin:2rem auto;padding:0 1rem}
header{display:flex;gap:.5rem;align-items:center}h1{font-size:1rem;margin:0 auto 0 0}
button{font:inherit;padding:.5rem 1rem;border:1px solid var(--line);border-radius:.5rem;cursor:pointer;background:transparent;color:inherit}
button.go{background:var(--ok);border-color:var(--ok);color:#fff}button.stop{color:var(--bad)}
section{border:1px solid var(--line);border-radius:.75rem;padding:1rem;margin:1rem 0}h2{margin:.2rem 0;font-size:1.3rem;overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%;margin:.75rem 0}td{border-top:1px solid var(--line);padding:.35rem .5rem .35rem 0;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}
td:first-child{opacity:.7;width:30%}.warn{border-left:4px solid var(--bad);padding:.25rem .75rem;margin:.5rem 0}
.guess td{border-left:4px solid #e08a00;padding-left:.5rem}input[type=text]{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin:.5rem 0}
.row{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.5rem}small{opacity:.75}</style>
<header><h1>AgenticHuman</h1><button id="pause"></button><button id="stop" class="stop">Stop the agent</button></header>
<main id="main" aria-live="assertive"></main><script>
const token=location.hash.slice(1),$=(t,p={},...k)=>{const e=Object.assign(document.createElement(t),p);e.append(...k.filter(x=>x!=null));return e};
const call=(path,body)=>fetch(path,{method:'POST',headers:{'x-token':token,'content-type':'application/json'},body:JSON.stringify(body||{})}).then(r=>r.ok?r.json():Promise.reject(r.status));
const table=(fields,guessed=[])=>fields&&fields.length?$('table',{},...fields.map(f=>$('tr',{className:guessed.includes(f.name)?'guess':''},$('td',{textContent:f.label||f.name}),$('td',{textContent:f.value+(guessed.includes(f.name)?'\\n(the agent did not say where this comes from)':'')})))):null;
const warn=t=>$('p',{className:'warn',textContent:t});
let shown='';
function draw(s){pause.textContent=s.paused?'Resume':'Pause';stop.disabled=s.stopped;const c=s.card,id=(c?c.id:'')+s.stopped+s.paused;if(id===shown)return;shown=id;main.textContent='';
if(!c){document.title='AgenticHuman';main.append($('p',{textContent:s.stopped?'Stopped. Restart the agent to use the browser again.':s.paused?'Paused. The agent waits for you.':'Nothing to decide. Keep this page open.'}));return}
document.title='Your OK is needed';const box=$('section');box.append($('small',{textContent:[c.kind,c.host].filter(Boolean).join(' · ')}),$('h2',{textContent:c.title}));
if(c.why)box.append($('p',{textContent:'Why you are asked: '+c.why}));
if(c.claim)box.append($('p',{textContent:'The agent said: "'+c.claim+'"'}));
if(c.mislabelled)box.append(warn('The button shows "'+c.visible+'" but calls itself "'+c.name+'".'));
if(c.repeat)box.append(warn('You already did this at '+new Date(c.repeat.at).toLocaleString()+' ('+c.repeat.outcome+').'));
for(const f of c.flinch||[])box.append(warn('Hidden text on this page talks to the agent: "'+f+'"'));
for(const f of c.surprises||[])box.append(warn(f.name+': '+f.value+' - '+f.why));
if(c.twins&&c.twins.length){box.append($('p',{textContent:'There are '+(c.twins.length+1)+' buttons with this name. This one is next to: '+(c.near||'(no text)')}));for(const t of c.twins)box.append($('div',{className:'row'},$('button',{textContent:'Use the one next to: '+t,onclick:()=>call('answer',{id:c.id,decision:'deny',note:'Use the button with the same name next to "'+t+'" instead.'})})))}
if(c.unread)box.append(warn('The agent has not received '+c.unread+' part(s) of this page.'));
if(c.readable===false)box.append(warn('This request cannot be read, so its contents are unknown.'));
if(c.destination)box.append($('p',{},$('small',{textContent:'Goes to: '+c.destination})));
if(c.fields)box.append(table(c.fields,c.guessed)||'');
for(const [i,p] of (c.steps||[]).entries())box.append($('h3',{textContent:(i+1)+'. '+p.label+' on '+p.host}),table((p.requests[0]||p).fields)||'');
const note=$('input',{type:'text',placeholder:c.type==='takeover'?'Anything the agent should know?':'If not, what should it do instead?',ariaLabel:'Note for the agent'});box.append(note);
const send=(decision,remember)=>call('answer',{id:c.id,decision,note:note.value,remember});const row=$('div',{className:'row'});
if(c.type==='takeover')row.append($('button',{className:'go',textContent:"I'm done",onclick:()=>send('allow')}),$('button',{textContent:'Skip this',onclick:()=>send('deny')}));
else{row.append($('button',{className:'go',textContent:'Allow once',onclick:()=>send('allow')}),$('button',{textContent:'No',onclick:()=>send('deny')}));
if(!c.once&&((c.type==='action'&&!['payment','destructive'].includes(c.kind))||c.type==='request'&&!(c.surprises||[]).length))row.append($('button',{textContent:'Always on this site',onclick:()=>send('allow',true)}));
if(c.type==='action')row.append($('button',{textContent:'Never on this site',onclick:()=>send('deny',true)}))}
box.append(row);main.append(box)}
pause.onclick=()=>call('pause');stop.onclick=()=>confirm('Stop the agent for good?')&&call('stop');
(async()=>{for(;;){try{draw(await call('state'))}catch(e){main.textContent=e===403?'This address is not valid.':'The agent is not running.';shown=''}await new Promise(r=>setTimeout(r,700))}})();
</script></html>`;

function openInBrowser(url) {
  const [command, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

class ApprovalWindow {
  /** host and port are for a container or a phone on your own network. The connection is not encrypted. */
  constructor({ gate, timeoutMs = 600_000, open = openInBrowser, listenOn = '127.0.0.1', host = listenOn === '0.0.0.0' ? '127.0.0.1' : listenOn, port = 0 }) {
    Object.assign(this, { listenOn, host, wantedPort: port, gate, timeoutMs, open, token: crypto.randomBytes(24).toString('hex'), card: null, seen: 0 });
  }

  async start() {
    if (this.server) return this;
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((ok, fail) => this.server.once('error', fail).listen(this.wantedPort, this.listenOn, ok));
    this.server.unref();
    this.port = this.server.address().port;
    return this;
  }
  get url() { return `http://${this.host}:${this.port}/#${this.token}`; }

  handle(req, res) {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, {
        'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      }).end(type === 'text/html' ? body : JSON.stringify(body));
    };
    // Another site could point its own name at this address.
    if (req.headers.host !== `${this.host}:${this.port}`) return send(403, {});
    if (req.method === 'GET' && req.url === '/') return send(200, PAGE, 'text/html');
    const given = Buffer.from(String(req.headers['x-token'] || '')), real = Buffer.from(this.token);
    if (req.method !== 'POST' || given.length !== real.length || !crypto.timingSafeEqual(given, real)) return send(403, {});
    let text = '';
    req.on('data', d => { if ((text += d).length > 20_000) req.destroy(); }).on('end', () => {
      let body = {};
      try { body = JSON.parse(text || '{}'); } catch { return send(400, {}); }
      if (req.url === '/state') {
        this.seen = Date.now();
        return send(200, { paused: this.gate.paused, stopped: this.gate.stopped, card: this.card?.card || null });
      }
      if (req.url === '/pause') this.gate.setPaused(!this.gate.paused, 'approval page');
      else if (req.url === '/stop') { this.gate.stop(); this.card?.done({ decision: 'deny', note: '' }); }
      else if (req.url === '/answer' && this.card && this.card.card.id === body.id)
        this.card.done({ decision: body.decision === 'allow' ? 'allow' : 'deny', note: String(body.note || '').slice(0, 1000), remember: body.remember === true });
      else return send(409, {});
      send(200, {});
    });
  }

  async ask(card) {
    await this.start();
    return new Promise(resolve => {
      const done = answer => { clearTimeout(timer); this.card = null; resolve(answer); };
      const timer = setTimeout(() => done({ decision: 'deny', nobody: true, error: 'no answer in time' }), this.timeoutMs);
      this.card = { card: { ...card, id: crypto.randomUUID() }, done };
      if (Date.now() - this.seen > 3000) this.open(this.url); // not open yet
    });
  }
  close() { this.server?.close(); this.server?.closeAllConnections?.(); }
}

/** The same card as plain text, for clients that ask the user themselves. */
function cardText(card) {
  const rows = (fields, pad = '') => (fields || []).map(f =>
    `${pad}${f.label || f.name}: ${f.value}${(card.guessed || []).includes(f.name) ? '  (the agent did not say where this comes from)' : ''}`);
  return [
    `${card.title}${card.host ? `  [${card.host}]` : ''}`,
    card.why && `Why you are asked: ${card.why}`,
    card.claim && `The agent said: "${card.claim}"`,
    card.mislabelled && `WARNING: the button shows "${card.visible}" but calls itself "${card.name}".`,
    card.repeat && `WARNING: you already did this at ${card.repeat.at} (${card.repeat.outcome}).`,
    ...(card.flinch || []).map(t => `WARNING: hidden text on this page talks to the agent: "${t}"`),
    ...(card.surprises || []).map(s => `WARNING: ${s.name}: ${s.value} - ${s.why}`),
    card.twins?.length && `There are ${card.twins.length + 1} buttons with this name. This one is next to: ${card.near || '(no text)'}. Others: ${card.twins.join(' | ')}`,
    card.unread && `WARNING: the agent has not received ${card.unread} part(s) of this page.`,
    card.readable === false && 'WARNING: this request cannot be read.',
    card.destination && `Goes to: ${card.destination}`,
    ...rows(card.fields),
    ...(card.steps || []).flatMap((s, i) => [`${i + 1}. ${s.label} on ${s.host}`, ...rows((s.requests?.[0] || s).fields, '   ')]),
  ].filter(Boolean).join('\n');
}

module.exports = { ApprovalWindow, cardText, openInBrowser };
