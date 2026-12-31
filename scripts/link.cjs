'use strict';
// Two-way calls between the proxy and the page layer, which run in different
// processes. JSON lines over a local socket, opened with a secret.
const net = require('net');
const crypto = require('crypto');

class Peer {
  constructor(socket, handlers) {
    Object.assign(this, { socket, handlers, next: 1, waiting: new Map() });
    let buffer = '';
    socket.setEncoding('utf8');
    socket.setNoDelay(true);
    socket.on('data', chunk => {
      buffer += chunk;
      for (let at; (at = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(at + 1)) this.receive(buffer.slice(0, at));
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.closed = true;
      for (const { reject } of this.waiting.values()) reject(new Error('The approval service is not running'));
      this.waiting.clear();
    });
  }
  async receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return this.socket.destroy(); }
    const { id, method, params, result, error } = message;
    if (method) {
      let reply;
      try {
        if (!Object.hasOwn(this.handlers, method)) throw new Error(`Unknown call ${method}`);
        reply = { id, result: (await this.handlers[method](params)) ?? null };
      } catch (e) {
        reply = { id, error: e.message };
      }
      if (!this.closed) this.socket.write(`${JSON.stringify(reply)}\n`);
    } else if (this.waiting.has(id)) {
      const { resolve, reject } = this.waiting.get(id);
      this.waiting.delete(id);
      error ? reject(new Error(error)) : resolve(result);
    }
  }
  call(method, params) {
    if (this.closed) return Promise.reject(new Error('The approval service is not running'));
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
}

/** { address, peer(), close() }. Only one page layer connects at a time. */
async function listen(handlers) {
  const token = crypto.randomBytes(24).toString('hex');
  let peer = null;
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    let head = '';
    const greet = chunk => {
      head += chunk;
      const at = head.indexOf('\n');
      if (at < 0) return head.length > 200 && socket.destroy();
      socket.off('data', greet);
      if (head.slice(0, at) !== token) return socket.destroy();
      peer = new Peer(socket, handlers);
      if (head.length > at + 1) socket.emit('data', head.slice(at + 1));
    };
    socket.on('data', greet);
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  server.unref();
  return {
    address: `127.0.0.1:${server.address().port}:${token}`,
    peer: () => (peer && !peer.closed ? peer : null),
    close: () => { peer?.socket.destroy(); server.close(); },
  };
}

async function connect(address, handlers) {
  const [host, port, token] = address.split(':');
  const socket = net.connect(Number(port), host);
  await new Promise((ok, fail) => socket.once('connect', ok).once('error', fail));
  socket.write(`${token}\n`);
  socket.unref();
  return new Peer(socket, handlers);
}

module.exports = { listen, connect, Peer };
