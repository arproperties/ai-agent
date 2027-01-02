import { __e } from './say';

const ASKS = 15; // how often a server that is still starting is asked again: it says itself when
async function request(path, { json, ...opts } = {}) {
  const ask = () => fetch(`/api${path}`, {
    ...opts,
    headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
    body: json ? JSON.stringify(json) : opts.body,
  });
  let res = await ask();
  for (let n = 0; n < ASKS && res.status === 503 && res.headers.get('retry-after'); n++) { // the practice copy on its way up (server/practice.js)
    await new Promise((r) => { setTimeout(r, Number(res.headers.get('retry-after')) * 1000 || 1000); });
    res = await ask();
  }
  if (res.status === 401 && !path.startsWith('/auth')) window.dispatchEvent(new Event('jarvis:signedout'));
  if (!res.ok) throw new Error(__e((await res.json().catch(() => ({}))).error) || `Request failed (${res.status})`);
  return res;
}

export const api = {
  get: (p) => request(p).then((r) => r.json()),
  post: (p, json) => request(p, { method: 'POST', json }).then((r) => r.json()),
  put: (p, json) => request(p, { method: 'PUT', json }).then((r) => r.json()),
  patch: (p, json) => request(p, { method: 'PATCH', json }).then((r) => r.json()),
  del: (p) => request(p, { method: 'DELETE' }).then((r) => r.json()),
  upload: (p, form) => request(p, { method: 'POST', body: form }).then((r) => r.json()),
  uploadPut: (p, form) => request(p, { method: 'PUT', body: form }).then((r) => r.json()),
};

/**
 * Who is signed in. A phone that just woke up, or opened the app again, often has no signal for a moment: that is no reason to
 * show somebody the sign-in, so it is asked a few times before it counts as nobody.
 */
export async function whoAmI(waits = [500, 1000, 2000, 4000]) {
  for (const ms of waits) {
    try { return await api.get('/auth/me'); } catch { await new Promise((r) => { setTimeout(r, ms); }); }
  }
  return api.get('/auth/me');
}

// POST /api/chat and read the server-sent events as they arrive
export async function streamChat(form, { signal, onEvent }) {
  const res = await request('/chat', { method: 'POST', body: form, signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (event && data) onEvent(event, JSON.parse(data));
    }
  }
}
