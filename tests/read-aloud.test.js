// A reply read aloud: what the voice is asked, that it read and did not answer, and how the sound reaches the phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { inParts, read, readAloud, wav } from '../server/readAloud.js';
import { inWords, tongue } from '../server/numberWords.js';
import { cachedPath, claim, prepare, streamTo } from '../server/tts.js';
import { splitForSpeech } from '../client/src/lib/pieces.js';

const tick = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });
/** A voice line that answers as told: one list of events for each time it is called. */
function voice(...answers) {
  const calls = [];
  class Socket {
    constructor(url, opts) { calls.push({ url, auth: opts.headers.Authorization, closed: false }); this.n = calls.length - 1; setTimeout(() => this.onopen?.()); }
    send(text) { calls[this.n].asked = JSON.parse(text).response; for (const e of answers[Math.min(this.n, answers.length - 1)]) setTimeout(() => this.onmessage({ data: JSON.stringify(e) })); }
    close() { calls[this.n].closed = true; }
  }
  return { calls, opts: { key: 'k', Socket, wait: 400 } };
}
const sound = (s) => ({ type: 'response.output_audio.delta', delta: Buffer.from(s).toString('base64') });
const said = (transcript) => ({ type: 'response.output_audio_transcript.done', transcript });
const done = (status = 'completed') => ({ type: 'response.done', response: { status } });

test('it is asked to read, not to answer, in the voice and tone of the agent, and what comes back is a file a phone plays', async () => {
  const text = 'The rent for unit 210 is $850. Is that late?';
  const v = voice([sound('abcd'), sound('ef'), said('The rent for unit two ten is eight hundred fifty dollars. Is that late?'), done()]);
  const file = await readAloud(text, 'sage', 'a calm manager', null, v.opts);
  const [call] = v.calls;
  assert.deepEqual([call.url, call.auth, call.closed], ['wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini', 'Bearer k', true]);
  assert.equal(call.asked.input[0].content[0].text, 'The rent for unit two hundred ten is eight hundred fifty dollars. Is that late?', 'never a number as figures: it swaps them');
  assert.match(call.asked.instructions, /never answer it[\s\S]*a calm manager/);
  assert.equal(call.asked.audio.output.voice, 'sage');
  assert.deepEqual([file.toString('latin1', 0, 4), file.readUInt32LE(4), file.readUInt32LE(24), file.readUInt32LE(40), file.toString('latin1', 44)], ['RIFF', 42, 24000, 6, 'abcdef']);

  const old = voice([sound('ab'), done()]);
  await readAloud('Hi.', 'onyx', null, null, old.opts);
  assert.equal(old.calls[0].asked.audio.output.voice, 'cedar', 'a voice that is gone gets the nearest');
});

test('when it says something else it is asked once more, and then it is an error, not a wrong answer', async () => {
  const text = 'The water heater in the laundry room was replaced yesterday.';
  const wrong = [sound('xx'), said('Sure, I can help you with that!'), done()];
  const right = [sound('ok'), said(text), done()];
  const v = voice(wrong, right);
  assert.equal((await readAloud(text, 'alloy', null, null, v.opts)).toString('latin1', 44), 'ok');
  assert.equal(v.calls.length, 2);
  await assert.rejects(readAloud(text, 'alloy', null, null, voice(wrong).opts), /said something else/);
  assert.equal(read('کرایہ ہر ماہ کی پہلی تاریخ کو ادا کریں', 'کرایہ ہر ماہ کی پہلی تاریخ کو ادا کریں۔'), 1, 'other alphabets count too');
});

test('a line that breaks, is refused, stops half way or never answers is an error, and hanging up ends it', async () => {
  const say = (v, signal) => readAloud('Hello there.', 'alloy', null, signal, v.opts);
  await assert.rejects(say(voice([{ type: 'error', error: { message: 'no credit' } }])), /no credit/);
  await assert.rejects(say(voice([sound('ab'), done('incomplete')])), /incomplete/);
  await assert.rejects(say(voice([done()])), /completed|no sound/);
  await assert.rejects(say(voice([])), /no answer/);
  await assert.rejects(readAloud('Hi', 'alloy', null, null, { key: '' }), /not configured/);
  const v = voice([]); const ctrl = new AbortController();
  const waiting = assert.rejects(say(v, ctrl.signal), /stopped/);
  await tick(); ctrl.abort(); await waiting;
  assert.equal(v.calls[0].closed, true);
});

test('the key really goes out with the line, and a refused line is an error', async () => {
  let auth = null;
  const server = createServer(); server.on('upgrade', (req, socket) => { auth = req.headers.authorization; socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  await assert.rejects(readAloud('Hello.', 'alloy', null, null, { key: 'made-up', line: `ws://127.0.0.1:${server.address().port}/?model=`, wait: 3000 }), /no line|closed/);
  server.close();
  assert.equal(auth, 'Bearer made-up');
});

test('a long reply is cut where a sentence ends, the first piece short, and nothing is lost', () => {
  const text = Array.from({ length: 60 }, (_, i) => `Unit ${i + 1} is clean and ready to show.`).join(' ');
  const pieces = splitForSpeech(text);
  assert.ok(pieces[0].length <= 240 && pieces.slice(1).every((p) => p.length <= 600) && pieces.every((p) => p.endsWith('.')));
  assert.equal(pieces.join(' '), text);
  assert.deepEqual(splitForSpeech('Short.'), ['Short.']);
  const parts = inParts(text);
  assert.ok(parts.every((p) => p.length <= 900)); assert.equal(parts.join(' '), text);
  assert.equal(inParts('x'.repeat(2000)).join('').length, 2000);
  assert.deepEqual(inParts(''), []);
});

test('two who ask for the same piece wait for one, it is kept, and it stops when everybody has hung up', async () => {
  const text = `piece ${Date.now()}`; const { key, cached } = prepare({ userId: 1, text, voice: 'alloy' });
  assert.deepEqual([cached, claim(key, 2), claim(key, 1).text], [false, null, text]);
  const res = () => Object.assign(new EventEmitter(), { sent: null, sendFile(f) { this.sent = f; } });
  let made = 0; let finish;
  const make = () => { made++; return new Promise((ok) => { finish = () => ok(wav(Buffer.from('abcd'))); }); };
  const [a, b] = [res(), res()];
  const both = [streamTo(key, claim(key, 1), a, make), streamTo(key, claim(key, 1), b, make)];
  a.emit('close'); finish(); await Promise.all(both);
  assert.deepEqual([made, a.sent, b.sent], [1, null, cachedPath(key)]);
  assert.equal(readFileSync(cachedPath(key)).toString('latin1', 44), 'abcd');
  assert.equal(prepare({ userId: 1, text, voice: 'alloy' }).cached, true);
  unlinkSync(cachedPath(key));

  const c = res(); let stopped = false;
  const gone = streamTo(key, claim(key, 1), c, (t, v, tone, signal) => new Promise((_, no) => { signal.addEventListener('abort', () => { stopped = true; no(new Error('stopped')); }); }));
  c.emit('close'); await gone;
  assert.deepEqual([stopped, c.sent, existsSync(cachedPath(key) || 'none')], [true, null, false]);
  await assert.rejects(streamTo(key, claim(key, 1), res(), async () => { throw new Error('no credit'); }), /no credit/);
});

test('amounts, units, dates, times and phone numbers are written out the way people say them, in all four languages', () => {
  const says = {
    'Unit 905 owes $905, due 2027-01-05 at 5:00 PM.': 'Unit nine hundred five owes nine hundred five dollars, due January fifth, twenty twenty-seven at five PM.',
    'The deposit is $1,120.50, the late fee $1.': 'The deposit is one thousand one hundred twenty dollars and fifty cents, the late fee one dollar.',
    'Call 409-555-0100 or (409) 555-0123.': 'Call four zero nine, five five five, zero one zero zero or four zero nine, five five five, zero one two three.',
    'On January 21st at 7:05 it was 12.5% of 2026.': 'On January twenty-first at seven oh five it was twelve point five percent of twenty twenty-six.',
    'Balance: -$45.00. Paid $0.75 on 1/3/2027.': 'Balance: minus forty-five dollars. Paid seventy-five cents on January third, twenty twenty-seven.',
    '1. Unit 12B has 2 bedrooms.\n2. 1,250 square feet': 'one. Unit twelve B has two bedrooms.\ntwo. one thousand two hundred fifty square feet',
    'La renta de la unidad 105 es de $901.50 y vence el 2027-02-01.': 'La renta de la unidad ciento cinco es de novecientos un dólares con cincuenta centavos y vence el primero de febrero de dos mil veintisiete.',
    'واحد ۲۱۰ آماده است. اجاره ۸۵۰ دلار است.': 'واحد دویست و ده آماده است. اجاره هشتصد و پنجاه دلار است.',
    'یونٹ 210 کا کرایہ $850 ہے۔': 'یونٹ دو سو دس کا کرایہ آٹھ سو پچاس ڈالر ہے۔',
  };
  for (const [text, want] of Object.entries(says)) assert.equal(inWords(text), want);
  assert.match(inWords('کرایہ 54 ڈالر ہے'), /چوّن/);
  assert.deepEqual(['The rent is late', 'La renta está atrasada', 'اجاره دیر شده است', 'کرایہ ابھی تک نہیں ملا', 'Ok', ''].map(tongue), ['en', 'es', 'fa', 'ur', 'en', 'en']);
  for (const odd of ['$', '$1.5 million', '99:99', '2027-13-45', '0071', '1234567890123', '3/4', '10-12', 'A210', 'v2.0.1', '$12,34', '…']) assert.doesNotMatch(inWords(odd), /\d|undefined|NaN/, `${odd}: ${inWords(odd)}`);
});
