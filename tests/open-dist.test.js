// The build ends by letting the web server read client/dist (client/openDist.js). The folder
// here is a pretend one, so the permissions can be checked on any machine, Windows included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, closedAbove } from '../client/openDist.js';

const plain = (p) => p.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/') || '/';
function pretend(tree) { // { path: [kind, mode] }
  const at = (p) => tree[plain(p)];
  return {
    statSync: (p) => ({ mode: at(p)[1] }),
    chmodSync: (p, mode) => { at(p)[1] = mode; },
    readdirSync: (p) => Object.keys(tree).filter((k) => k !== plain(p) && k.slice(0, k.lastIndexOf('/')) === plain(p))
      .map((k) => ({ name: k.slice(k.lastIndexOf('/') + 1), isDirectory: () => tree[k][0] === 'dir', isFile: () => tree[k][0] === 'file' })),
  };
}

test('files and folders built as private can be read by everyone, and nothing else is touched', () => {
  const tree = {
    '/app/client': ['dir', 0o700], '/app/client/.env': ['file', 0o600],
    '/app/client/dist': ['dir', 0o700], '/app/client/dist/index.html': ['file', 0o600], '/app/client/dist/sw.js': ['file', 0o644],
    '/app/client/dist/assets': ['dir', 0o700], '/app/client/dist/assets/index.js': ['file', 0o600], '/app/client/dist/out': ['link', 0o600],
  };
  assert.equal(openDist('/app/client/dist', pretend(tree)), 4);
  assert.deepEqual(Object.entries(tree).map(([p, [, m]]) => [p, m.toString(8)]), [
    ['/app/client', '700'], ['/app/client/.env', '600'],
    ['/app/client/dist', '755'], ['/app/client/dist/index.html', '644'], ['/app/client/dist/sw.js', '644'],
    ['/app/client/dist/assets', '755'], ['/app/client/dist/assets/index.js', '644'], ['/app/client/dist/out', '600'],
  ]);
  assert.equal(openDist('/app/client/dist', pretend(tree)), 0); // a second build finds nothing to do
});

test('a closed folder above is named, not opened', () => {
  const tree = { '/': ['dir', 0o755], '/home': ['dir', 0o755], '/home/lease': ['dir', 0o750], '/home/lease/client': ['dir', 0o755], '/home/lease/client/dist': ['dir', 0o755] };
  assert.deepEqual(closedAbove('/home/lease/client/dist', pretend(tree)).map(plain), ['/home/lease']);
  assert.equal(tree['/home/lease'][1], 0o750);
});
