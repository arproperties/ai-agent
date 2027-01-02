import { Socket } from 'node:net';

// The practice copy (server/practiceCopy.js) speaks to nobody outside but the two services that answer its chats and its voice,
// and to its own database. So no text, email, notice or calendar can leave it, whatever somebody types into it: every
// connection of this process goes through here, and any other is refused before it is made.

const MAY = new Set(['api.anthropic.com', 'api.openai.com']);

/** Put the wall up. `database`: the port of the copy's own database on this machine. */
export function wall(database) {
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function walled(...args) {
    // connect(options), connect(port, host), connect(path); net itself hands over [options, callback]
    const a = Array.isArray(args[0]) ? args[0] : args;
    const to = a[0] && typeof a[0] === 'object' ? a[0] : typeof a[0] === 'string' && !/^\d+$/.test(a[0]) ? { path: a[0] } : { port: a[0], host: typeof a[1] === 'string' ? a[1] : undefined };
    const port = Number(to.port);
    const host = String(to.host || 'localhost').toLowerCase();
    if (!to.path && ((port === 443 && MAY.has(host)) || (port === database && host === '127.0.0.1'))) return connect.apply(this, args);
    process.nextTick(() => this.destroy(Object.assign(new Error('This is the practice copy: nothing leaves it.'), { code: 'EACCES' })));
    return this;
  };
}
