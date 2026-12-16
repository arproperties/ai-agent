import * as nodeFs from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// nginx hands out client/dist, and it runs as its own user. When the build runs under a
// login that keeps new files private, nginx may not read them, and the public site answers
// 403 while the app itself, which owns the files, still says all is well (2026-12-16).
// So the build ends by letting everyone read what it made. These files are sent to every
// visitor anyway; nothing outside the folder is changed.

/** Lets everyone read the folder's files and open its folders. Returns how many were closed before. */
export function openDist(dir, fs = nodeFs) {
  let opened = 0;
  const allow = (path, bits) => {
    const mode = fs.statSync(path).mode & 0o777;
    if ((mode & bits) === bits) return;
    fs.chmodSync(path, mode | bits);
    opened++;
  };
  const walk = (folder) => {
    allow(folder, 0o055);
    for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) allow(path, 0o044); // a link is left alone: it could lead out of the folder
    }
  };
  walk(dir);
  return opened;
}

/** The folders above that other users may not pass through. They are the server's to change, so they are only named. */
export function closedAbove(dir, fs = nodeFs) {
  const closed = [];
  for (let at = dirname(resolve(dir)); ; at = dirname(at)) {
    if (!(fs.statSync(at).mode & 0o001)) closed.push(at);
    if (at === dirname(at)) return closed;
  }
}

/** The Vite plugin: runs last, after the service worker is written. A failure is said, not thrown: the build itself is fine. */
export default function openDistPlugin() {
  let dir;
  return {
    name: 'open-dist',
    apply: 'build',
    configResolved(config) { dir = resolve(config.root, config.build.outDir); },
    closeBundle: {
      order: 'post',
      sequential: true,
      handler() {
        if (process.platform === 'win32') return; // Windows keeps no such permissions
        try {
          console.log(`open-dist: ${openDist(dir)} files and folders were closed to the web server, now open`);
          for (const folder of closedAbove(dir)) console.warn(`open-dist: the web server may not be able to pass through ${folder}`);
        } catch (e) { console.warn(`open-dist: could not open ${dir} to the web server: ${e.message}`); }
      },
    },
  };
}
