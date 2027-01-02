import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { wall } from './practiceWall.js';

// The practice copy itself: the whole server once more, in a process of its own, on a database that is only in its memory,
// with made-up people in it (server/practiceSeed.js). server/practice.js starts it for somebody from an app store, hands
// over an empty folder for its files, and stops it again. Nobody starts it by hand, and it never takes another database.

const no = (why) => { console.error(why); process.exit(1); };
if (process.env.PRACTICE_COPY !== '1' || !process.send) no('The practice copy is started by the server (server/practice.js).');
if (process.env.DATABASE_URL) no('The practice copy takes no database but its own.');

// The server that started it is gone, or stops it: so is this, with its files.
for (const end of ['disconnect', 'SIGINT', 'SIGTERM']) process.on(end, () => { try { rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch { /* the next start clears it away */ } process.exit(0); });

const db = await PGlite.create({ extensions: { vector } });
await db.exec('CREATE EXTENSION IF NOT EXISTS vector');
const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 50 });
await socket.start();
const at = socket.getServerConn();
wall(Number(at.split(':').pop()));

process.env.DATABASE_URL = `postgres://practice@${at}/practice`;
process.env.EMAIL_KEY = randomBytes(32).toString('base64'); // what it keeps locked is locked with a key of its own
await import('./index.js'); // fills it with the made-up people, then says where it listens
