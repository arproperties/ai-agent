// Numbers as words, for a text that is read aloud (readAloud.js). The voice sometimes swaps the figures of a number: "$905"
// came out as "nine fifty" (2027-01-01). Written out it says them right, so it never gets to see a figure.
const list = (s) => s.split(' ');
const EN = list('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen');
const EN10 = list('- - twenty thirty forty fifty sixty seventy eighty ninety');
const EN_TH = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const ES = list('cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve');
const ES10 = list('- - - treinta cuarenta cincuenta sesenta setenta ochenta noventa');
const ES100 = list('- ciento doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos');
const FA = list('صفر یک دو سه چهار پنج شش هفت هشت نه ده یازده دوازده سیزده چهارده پانزده شانزده هفده هجده نوزده');
const FA10 = list('- - بیست سی چهل پنجاه شصت هفتاد هشتاد نود');
const FA100 = list('- صد دویست سیصد چهارصد پانصد ششصد هفتصد هشتصد نهصد');
const UR = list('صفر ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس بیس اکیس بائیس تیئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس چالیس اکتالیس بیالیس تینتالیس چوالیس پینتالیس چھالیس سینتالیس اڑتالیس انچاس پچاس اکاون باون ترپن چوّن پچپن چھپن ستاون اٹھاون انسٹھ ساٹھ اکسٹھ باسٹھ ترسٹھ چونسٹھ پینسٹھ چھیاسٹھ سڑسٹھ اڑسٹھ انہتر ستر اکہتر بہتر تہتر چوہتر پچھتر چھہتر ستتر اٹھہتر اناسی اسی اکیاسی بیاسی تریاسی چوراسی پچاسی چھیاسی ستاسی اٹھاسی نواسی نوے اکانوے بانوے ترانوے چورانوے پچانوے چھیانوے ستانوے اٹھانوے ننانوے');
// 54 carries its double sound: without it the voice says another word.
const div = (n, by) => [Math.floor(n / by), n % by];

const en = (n) => {
  for (const [by, name] of [[1e6, 'million'], [1e3, 'thousand'], [100, 'hundred']]) if (n >= by) { const [a, b] = div(n, by); return `${en(a)} ${name}${b ? ` ${en(b)}` : ''}`; }
  if (n < 20) return EN[n];
  const [a, b] = div(n, 10); return EN10[a] + (b ? `-${EN[b]}` : '');
};
// Before another word "uno" gets shorter: veintiún mil, treinta y un dólares.
const short = (s) => s.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');
const es = (n) => {
  if (n >= 1e6) { const [a, b] = div(n, 1e6); return `${a === 1 ? 'un millón' : `${short(es(a))} millones`}${b ? ` ${es(b)}` : ''}`; }
  if (n >= 1000) { const [a, b] = div(n, 1000); return `${a === 1 ? '' : `${short(es(a))} `}mil${b ? ` ${es(b)}` : ''}`; }
  if (n === 100) return 'cien';
  if (n > 100) { const [a, b] = div(n, 100); return ES100[a] + (b ? ` ${es(b)}` : ''); }
  if (n < 30) return ES[n];
  const [a, b] = div(n, 10); return ES10[a] + (b ? ` y ${ES[b]}` : '');
};
const fa = (n) => {
  const join = (a, b) => (b ? `${a} و ${fa(b)}` : a);
  if (n >= 1e6) { const [a, b] = div(n, 1e6); return join(`${fa(a)} میلیون`, b); }
  if (n >= 1000) { const [a, b] = div(n, 1000); return join(a === 1 ? 'هزار' : `${fa(a)} هزار`, b); }
  if (n >= 100) { const [a, b] = div(n, 100); return join(FA100[a], b); }
  if (n < 20) return FA[n];
  const [a, b] = div(n, 10); return join(FA10[a], b);
};
const ur = (n) => {
  for (const [by, name] of [[1e7, 'کروڑ'], [1e5, 'لاکھ'], [1e3, 'ہزار'], [100, 'سو']]) if (n >= by) { const [a, b] = div(n, by); return `${ur(a)} ${name}${b ? ` ${ur(b)}` : ''}`; }
  return UR[n];
};

const ordinal = (n) => en(n).replace(/[a-z]+$/, (w) => EN_TH[w] || (w.endsWith('y') ? `${w.slice(0, -1)}ieth` : `${w}th`));
// 2027 is said as a year in English. In the others it is a number like any other.
const year = (n) => { const [a, b] = div(n, 100); return b >= 10 ? `${en(a)} ${en(b)}` : a === 20 ? en(n) : b ? `${en(a)} oh ${en(b)}` : `${en(a)} hundred`; };
const MONTHS = {
  en: list('January February March April May June July August September October November December'),
  es: list('enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'),
  fa: list('ژانویه فوریه مارس آوریل مه ژوئن ژوئیه اوت سپتامبر اکتبر نوامبر دسامبر'),
  ur: list('جنوری فروری مارچ اپریل مئی جون جولائی اگست ستمبر اکتوبر نومبر دسمبر'),
};
const SAY = {
  en: { n: en, one: 'dollar', many: 'dollars', cent: 'cent', cents: 'cents', and: 'and', percent: 'percent', point: 'point', minus: 'minus',
    date: (y, m, d) => `${MONTHS.en[m - 1]} ${ordinal(d)}, ${year(y)}`, time: (h, m) => `${en(h)}${m ? ` ${m < 10 ? 'oh ' : ''}${en(m)}` : ''}` },
  es: { n: es, one: 'dólar', many: 'dólares', cent: 'centavo', cents: 'centavos', and: 'con', percent: 'por ciento', point: 'punto', minus: 'menos',
    date: (y, m, d) => `${d === 1 ? 'primero' : es(d)} de ${MONTHS.es[m - 1]} de ${es(y)}`, time: (h, m) => `${h === 1 ? 'una' : es(h)}${m ? ` y ${es(m)}` : ''}` },
  fa: { n: fa, one: 'دلار', many: 'دلار', cent: 'سنت', cents: 'سنت', and: 'و', percent: 'درصد', point: 'ممیز', minus: 'منفی',
    date: (y, m, d) => `${fa(d)} ${MONTHS.fa[m - 1]} ${fa(y)}`, time: (h, m) => `${fa(h)}${m ? ` و ${fa(m)} دقیقه` : ''}` },
  ur: { n: ur, one: 'ڈالر', many: 'ڈالر', cent: 'سینٹ', cents: 'سینٹ', and: 'اور', percent: 'فیصد', point: 'اعشاریہ', minus: 'منفی',
    date: (y, m, d) => `${ur(d)} ${MONTHS.ur[m - 1]} ${ur(y)}`, time: (h, m) => `${ur(h)}${m ? ` بج کر ${ur(m)} منٹ` : ' بجے'}` },
};

/** Which of our four languages a text is in. */
export function tongue(text) {
  const t = String(text);
  if ((t.match(/[\u0600-\u06FF]/g) || []).length * 3 > (t.match(/[a-z]/gi) || []).length) return /[ٹڈڑںےھہۂۓ]/.test(t) ? 'ur' : 'fa';
  const count = (re) => (t.match(re) || []).length;
  const spanish = count(/[¿¡ñáéíóú]/gi) + count(/\b(el|la|los|las|de|del|que|es|en|un|una|por|para|con|su|se|al|hay|renta|unidad)\b/gi);
  return spanish > count(/\b(the|is|are|of|to|and|in|for|at|on|has|have|was|it|you|rent|unit|no|not)\b/gi) ? 'es' : 'en';
}

const MAX = 999_999_999;
/** The text with every number written out, the way people say it. */
export function inWords(text, lang = tongue(text)) {
  const s = SAY[lang];
  const whole = (x) => Number(String(x).replace(/,/g, ''));
  const each = (x) => [...String(x)].filter((c) => c >= '0' && c <= '9').map((c) => s.n(Number(c))).join(' ');
  const number = (x) => (whole(x) > MAX || /^0\d/.test(x) ? each(x) : s.n(whole(x)));
  const money = (sign, x, part) => {
    const n = whole(x); if (n > MAX) return null;
    const c = part ? Number(part) : 0;
    const head = lang === 'es' ? short(s.n(n)) : s.n(n);
    return `${sign ? `${s.minus} ` : ''}${n || !c ? `${head}${lang === 'es' && n >= 1e6 && n % 1e6 === 0 ? ' de' : ''} ${n === 1 ? s.one : s.many}` : ''}${c ? `${n ? ` ${s.and} ` : ''}${lang === 'es' ? short(s.n(c)) : s.n(c)} ${c === 1 ? s.cent : s.cents}` : ''}`;
  };
  const real = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y < 2100;
  return String(text)
    .replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x6F0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660).replace(/(\d)٬(?=\d)/g, '$1,').replace(/(\d)٫(?=\d)/g, '$1.')
    // a phone number, figure by figure
    .replace(/(?<![\d.,-])(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]{1,2}(\d{3})[\s.-](\d{4})(?![\d-])/g, (_, a, b, c) => `${each(a)}, ${each(b)}, ${each(c)}`)
    .replace(/(?<![\d/-])(\d{4})-(\d{2})-(\d{2})(?![\d/-])/g, (all, y, m, d) => (real(+y, +m, +d) ? s.date(+y, +m, +d) : all))
    .replace(/(?<![\d/-])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/-])/g, (all, m, d, y) => (real(+y, +m, +d) ? s.date(+y, +m, +d) : all))
    .replace(/(-\s?)?\$\s?(\d+(?:,\d{3})*)(?:\.(\d{2}))?(?![.,]?\d)(?!\s?(?:k|m|million|mil)\b)/gi, (all, sign, x, part) => money(sign, x, part) ?? all)
    .replace(/(?<![\d:])(\d{1,2}):(\d{2})(?::\d{2})?(?![\d:])/g, (all, h, m) => (+h < 24 && +m < 60 ? s.time(+h, +m) : all))
    .replace(/\$/g, '')
    .replace(/(\d)\s?[%٪]/g, `$1 ${s.percent}`)
    .replace(/\b(\d{1,3})(st|nd|rd|th)\b/gi, (all, n) => (lang === 'en' ? ordinal(+n) : all))
    .replace(/(?<![\d.,])((?:19|20)\d{2})(?![\d,]|\.\d)/g, (all, y) => (lang === 'en' ? year(+y) : all))
    .replace(/(?<![\d.])(\d+(?:,\d{3})*)\.(\d+)(?![\d.])/g, (_, a, b) => `${number(a)} ${s.point} ${each(b)}`)
    .replace(/(\d)([a-z]{1,2})\b/gi, '$1 $2').replace(/\b([a-z]{1,3})(\d)/gi, '$1 $2')
    .replace(/\d{1,3}(?:,\d{3})+(?!\d)|\d+/g, number);
}
