// The WhatsApp rent assistant's script laid out as one chat to read, from the texts on the Scripts screen.
// The names, dates and prices are examples; the real ones come from the apartments and the price steps.
const SAMPLE = {
  label: '1 bedroom with balcony', price: 'AED 8,000', total: 'AED 24,000', months: '12', nights: '3',
  checkin: '2026-12-25', checkout: '2026-12-28', first: 'Sara',
};

/** A text with its {words} filled in with the examples. */
export function example(texts, settings, t, more = {}) {
  const vars = {
    ...SAMPLE, assistant: settings.assistant, phone: settings.receptionPhone ? ` on ${settings.receptionPhone}` : '',
    best: texts.best_12, ...more,
  };
  vars.reception = String(texts.reception || '').replace('{phone}', vars.phone);
  return String(t || '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

export function chatScript({ texts, settings, greeting, questions, apartments = [] }) {
  const open = apartments.filter((a) => a.active && a.label);
  const label = open[0]?.label || SAMPLE.label;
  const list = open.map((a) => `- ${a.label}${a.building ? `, ${a.building}` : ''}: AED ${Number(a.monthly_rent).toLocaleString('en-US')} per month (12 months)`).join('\n');
  const fill = (t, more = {}) => example(texts, settings, t, { label, ...more });
  const reception = fill(texts.reception);
  const ars = (key, more) => ['ars', fill(texts[key], more)];
  const guest = (text) => ['guest', text];
  const night = { price: 'AED 300', total: 'AED 900' };

  const asked = questions.flatMap((q) => [
    ['ars', fill(q.text) + (q.type === 'choice' ? `\n[ ${(q.options || []).map((o) => o.trim()).filter(Boolean).join(' ] [ ')} ]` : '')],
    guest('(their answer)'),
  ]);

  return [
    ...(greeting.on ? [{ title: 'Greeting', lines: [guest('Hi'), ['ars', greeting.text]] }] : []),
    { title: 'Start', lines: [guest('rent'), ['ars', `${fill(texts.hello)}${list ? `\n\n${list}` : ''}`], guest('Chooses an apartment'), ars('picked')] },
    { title: 'By the month', lines: [guest('By the month'), ars('ask_months'), guest('12'), ars('quote_month'), guest('7000'), ars('counter_month', { price: 'AED 7,900' }), guest('7000'), ars('final_month', { price: 'AED 7,850' }), guest('Accept'), ars('accepted_month', { price: 'AED 7,850' })] },
    { title: 'By the night', lines: [guest('By the night'), ars('ask_checkin'), guest('25/12/2026'), ars('ask_checkout'), guest('28/12/2026'), ars('ask_guests'), guest('2'), ars('quote_night', night), guest('200'), ars('counter_night', { price: 'AED 250', total: 'AED 750' }), guest('200'), ars('final_night', { price: 'AED 230', total: 'AED 690' }), guest('Accept'), ars('accepted_night', { price: 'AED 230', total: 'AED 690' })] },
    { title: 'Their details', lines: [guest('Sara Khan'), ...asked, ars('thanks')] },
    { title: 'Other replies', lines: [guest('No, thank you'), ars('decline'), guest('stop'), ars('ended'), guest('Can I talk to someone?'), ['ars', reception]] },
  ];
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The same chat as a page on its own, to open, print or send. */
export function scriptHtml(parts) {
  const body = parts.map((p) => `<h2>${esc(p.title)}</h2>${p.lines.map(([who, text]) => `<p class="${who}">${esc(text)}</p>`).join('')}`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WhatsApp script</title>
<style>
body{font:15px/1.4 system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;background:#efeae2;color:#111}
h2{font-size:16px;margin:28px 0 8px}
p{white-space:pre-wrap;padding:8px 12px;border-radius:10px;width:fit-content;max-width:80%;margin:6px 0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.ars{background:#fff}
.guest{background:#d9fdd3;margin-left:auto;font-style:italic}
</style></head><body>
<h1>WhatsApp script</h1>
${body}
</body></html>`;
}
