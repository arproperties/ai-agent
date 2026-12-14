// Loaded before anything else by scripts/boss-test.js. The test runs the real chat code, so it
// must be impossible, not just unlikely, for it to email, push or reach saifsys: every
// connection except the local test database and Claude is refused.
import net from 'node:net';
import tls from 'node:tls';

const allowed = (host) => ['127.0.0.1', 'localhost', '::1', 'api.anthropic.com'].includes(host);
const hostOf = (args) => {
  const a = Array.isArray(args[0]) ? args[0][0] : args[0];
  return typeof a === 'object' && a ? (a.servername || a.host || 'localhost') : (typeof args[1] === 'string' ? args[1] : 'localhost');
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  const host = hostOf(args);
  if (!allowed(host)) {
    process.nextTick(() => this.destroy(new Error(`boss-test: connection to ${host} refused`)));
    return this;
  }
  return connect.apply(this, args);
};
export const isGuarded = () => net.Socket.prototype.connect.name === 'guarded' && !!tls;
