// Signs the Android app, with nothing but Node: node phone/sign.mjs <in.apk or .aab> <out> <folder with key.pem and cert.pem>
//
// A phone takes an update only from whoever signed the app it has. That key is therefore never in this repository nor at
// GitHub: the app is built there without a signature (.github/workflows/phone.yml), and signed on the office's computer.
// What is written is Android's "APK Signature Scheme v2", which every phone the app runs on (Android 8 and up) checks.
//
// The Play Store takes a bundle (.aab) instead, signed the way a Java archive is: Google sees by it that it comes from this
// office, makes the apps for the phones out of it, and signs those itself.
import { createHash, createPrivateKey, createPublicKey, sign, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

const RSA_SHA256 = 0x0103;
const SCHEME_V2 = 0x7109871a;
const CHUNK = 1024 * 1024;
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const sized = (...parts) => { const b = Buffer.concat(parts); return Buffer.concat([u32(b.length), b]); };
const sha = (...parts) => { const h = createHash('sha256'); parts.forEach((p) => h.update(p)); return h.digest(); };

/** Where a zip's list of files begins, and its last record. */
function ends(apk) {
  for (let i = apk.length - 22; i >= Math.max(0, apk.length - 22 - 65535); i--) {
    if (apk.readUInt32LE(i) === 0x06054b50 && i + 22 + apk.readUInt16LE(i + 20) === apk.length) return { list: apk.readUInt32LE(i + 16), last: i };
  }
  throw new Error('That is not an APK.');
}

export function signApk(apk, keyPem, certPem) {
  const { list, last } = ends(apk);
  if (apk.subarray(list - 16, list).toString('latin1') === 'APK Sig Block 42') throw new Error('It is signed already.');
  const key = createPrivateKey(keyPem);
  const cert = new X509Certificate(certPem);
  if (key.asymmetricKeyType !== 'rsa' || !cert.checkPrivateKey(key)) throw new Error('The key and the certificate do not belong together.');
  // The files, their list and the last record, each in pieces of a megabyte.
  const chunks = [];
  for (const part of [apk.subarray(0, list), apk.subarray(list, last), apk.subarray(last)]) {
    for (let at = 0; at < part.length; at += CHUNK) { const c = part.subarray(at, at + CHUNK); chunks.push(sha(Buffer.from([0xa5]), u32(c.length), c)); }
  }
  const digest = sha(Buffer.from([0x5a]), u32(chunks.length), ...chunks);
  const signed = Buffer.concat([sized(sized(u32(RSA_SHA256), sized(digest))), sized(sized(cert.raw)), sized()]);
  const signature = sign('sha256', signed, key);
  const signer = Buffer.concat([sized(signed), sized(sized(u32(RSA_SHA256), sized(signature))), sized(createPublicKey(key).export({ type: 'spki', format: 'der' }))]);
  const value = sized(sized(signer));
  const pair = Buffer.concat([u64(4 + value.length), u32(SCHEME_V2), value]);
  const size = u64(pair.length + 8 + 16);
  const block = Buffer.concat([size, pair, size, Buffer.from('APK Sig Block 42', 'latin1')]);
  const tail = Buffer.from(apk.subarray(last));
  tail.writeUInt32LE(list + block.length, 16); // the list of files moved behind the signature
  return Buffer.concat([apk.subarray(0, list), block, apk.subarray(list, last), tail]);
}

// ---- a bundle: META-INF/MANIFEST.MF, JNRPRO.SF and JNRPRO.RSA, as jarsigner writes them

const der = (tag, ...parts) => {
  const b = Buffer.concat(parts);
  const n = b.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), b]);
};
/** The pieces inside one piece of DER, each with its own head. */
function pieces(b) {
  const read = (at) => {
    const first = b[at + 1];
    const more = first & 0x80 ? first & 0x7f : 0;
    const size = more ? b.readUIntBE(at + 2, more) : first;
    return { body: at + 2 + more, end: at + 2 + more + size };
  };
  const out = [];
  for (let at = read(0).body; at < b.length;) { const { end } = read(at); out.push(b.subarray(at, end)); at = end; }
  return out;
}
const oid = (hex) => Buffer.from(hex, 'hex');
const SHA256 = der(0x30, oid('0609608648016503040201'), der(0x05));
const RSA = der(0x30, oid('06092a864886f70d010101'), der(0x05));
const ONE = der(0x02, Buffer.from([1]));

/** PKCS #7: who signed `what`, and the signature, without `what` itself. */
function pkcs7(what, key, cert) {
  const parts = pieces(pieces(cert.raw)[0]);
  const [serial, , issuer] = parts[0][0] === 0xa0 ? parts.slice(1) : parts; // a version comes first in all but the oldest certificates
  const signer = der(0x30, ONE, der(0x30, issuer, serial), SHA256, RSA, der(0x04, sign('sha256', what, key)));
  const signed = der(0x30, ONE, der(0x31, SHA256), der(0x30, oid('06092a864886f70d010701')), der(0xa0, cert.raw), der(0x31, signer));
  return der(0x30, oid('06092a864886f70d010702'), der(0xa0, signed));
}

/** A line of a manifest is 70 bytes at most, and goes on after a space. */
function line(text) {
  const b = Buffer.from(text);
  const out = [b.subarray(0, 70)];
  for (let at = 70; at < b.length; at += 69) out.push(Buffer.from(' '), b.subarray(at, at + 69));
  return Buffer.concat(out.flatMap((p, i) => (i % 2 ? [Buffer.from('\r\n'), p] : [p])).concat(Buffer.from('\r\n')));
}
const END = Buffer.from('\r\n');

export function signAab(aab, keyPem, certPem) {
  const { list, last } = ends(aab);
  const key = createPrivateKey(keyPem);
  const cert = new X509Certificate(certPem);
  if (key.asymmetricKeyType !== 'rsa' || !cert.checkPrivateKey(key)) throw new Error('The key and the certificate do not belong together.');
  const names = [];
  const files = [];
  for (let at = list; at < last;) {
    const [how, packed, n, more, note, start] = [aab.readUInt16LE(at + 10), aab.readUInt32LE(at + 20), aab.readUInt16LE(at + 28), aab.readUInt16LE(at + 30), aab.readUInt16LE(at + 32), aab.readUInt32LE(at + 42)];
    const name = aab.subarray(at + 46, at + 46 + n).toString();
    if (/^META-INF\/(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC))$/i.test(name)) throw new Error('It is signed already.');
    if (!name.endsWith('/')) {
      const body = start + 30 + aab.readUInt16LE(start + 26) + aab.readUInt16LE(start + 28);
      const raw = aab.subarray(body, body + packed);
      files.push({ name, hash: sha(how === 8 ? inflateRawSync(raw) : raw).toString('base64') });
    }
    names.push({ at, size: 46 + n + more + note, start });
    at += 46 + n + more + note;
  }
  const sections = files.map((f) => Buffer.concat([line(`Name: ${f.name}`), line(`SHA-256-Digest: ${f.hash}`), END]));
  const manifest = Buffer.concat([line('Manifest-Version: 1.0'), END, ...sections]);
  const sf = Buffer.concat([line('Signature-Version: 1.0'), line(`SHA-256-Digest-Manifest: ${sha(manifest).toString('base64')}`), END,
    ...files.flatMap((f, i) => [line(`Name: ${f.name}`), line(`SHA-256-Digest: ${sha(sections[i]).toString('base64')}`), END])]);
  // The three go in front, where a reader that goes from start to end looks for them; all that was there moves up.
  const before = [];
  const listed = [];
  let moved = 0;
  for (const [name, data] of [['META-INF/MANIFEST.MF', manifest], ['META-INF/JNRPRO.SF', sf], ['META-INF/JNRPRO.RSA', pkcs7(sf, key, cert)]]) {
    const head = Buffer.alloc(26); // from "version needed" on: the same in both places
    head.writeUInt16LE(20, 0); head.writeUInt16LE(0x0800, 2); head.writeUInt16LE(0x21, 8);
    head.writeUInt32LE(crc32(data), 10); head.writeUInt32LE(data.length, 14); head.writeUInt32LE(data.length, 18); head.writeUInt16LE(name.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(moved, 10);
    listed.push(u32(0x02014b50), Buffer.from([20, 0]), head, tail, Buffer.from(name));
    const local = Buffer.concat([u32(0x04034b50), head, Buffer.from(name), data]);
    before.push(local);
    moved += local.length;
  }
  for (const f of names) { const c = Buffer.from(aab.subarray(f.at, f.at + f.size)); c.writeUInt32LE(f.start + moved, 42); listed.push(c); }
  const index = Buffer.concat(listed);
  const tail = Buffer.from(aab.subarray(last));
  for (const at of [8, 10]) tail.writeUInt16LE(names.length + 3, at);
  tail.writeUInt32LE(index.length, 12);
  tail.writeUInt32LE(list + moved, 16);
  return Buffer.concat([...before, aab.subarray(0, list), index, tail]);
}

if (process.argv[1]?.endsWith('sign.mjs')) {
  const [from, to, keys] = process.argv.slice(2);
  if (!keys) { console.error('node phone/sign.mjs <in.apk or .aab> <out> <folder with key.pem and cert.pem>'); process.exit(1); }
  const out = (from.endsWith('.aab') ? signAab : signApk)(readFileSync(from), readFileSync(join(keys, 'key.pem')), readFileSync(join(keys, 'cert.pem')));
  writeFileSync(to, out);
  console.log(`Signed: ${to}, ${(out.length / 1048576).toFixed(1)} MB, sha256 ${sha(out).toString('hex')}`);
}
