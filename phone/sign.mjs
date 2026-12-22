// Signs the Android app, with nothing but Node: node phone/sign.mjs <in.apk> <out.apk> <folder with key.pem and cert.pem>
//
// A phone takes an update only from whoever signed the app it has. That key is therefore never in this repository nor at
// GitHub: the app is built there without a signature (.github/workflows/phone.yml), and signed on the office's computer.
// What is written is Android's "APK Signature Scheme v2", which every phone the app runs on (Android 8 and up) checks.
import { createHash, createPrivateKey, createPublicKey, sign, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

if (process.argv[1]?.endsWith('sign.mjs')) {
  const [from, to, keys] = process.argv.slice(2);
  if (!keys) { console.error('node phone/sign.mjs <in.apk> <out.apk> <folder with key.pem and cert.pem>'); process.exit(1); }
  const out = signApk(readFileSync(from), readFileSync(join(keys, 'key.pem')), readFileSync(join(keys, 'cert.pem')));
  writeFileSync(to, out);
  console.log(`Signed: ${to}, ${(out.length / 1048576).toFixed(1)} MB, sha256 ${sha(out).toString('hex')}`);
}
