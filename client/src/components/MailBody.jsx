import { useEffect, useRef, useState } from 'react';

// An email as its sender laid it out: tables, bold, colours, logos. Shown in a frame that runs
// no scripts and opens links in a new tab, on white, because emails are designed for white.
// Plain-text emails (no HTML) show as text. Many senders' plain-text copy runs a table's
// cells together into one line, which is why the HTML is preferred (2026-12-14).

const HEAD = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src data: https:">
<base target="_blank">
<style>html,body{margin:0}body{padding:14px 16px;font:14px/1.5 -apple-system,system-ui,"Segoe UI",sans-serif;color:#1d1b2e;background:#fff;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}</style>`;

export default function MailBody({ mail, className = '' }) {
  const frame = useRef(null);
  const [height, setHeight] = useState(200);
  useEffect(() => {
    const f = frame.current;
    if (!f || !mail.html) return undefined;
    let ro;
    const fit = () => {
      const doc = f.contentDocument;
      if (!doc?.documentElement) return;
      setHeight(Math.min(Math.max(doc.documentElement.scrollHeight, 80), 1600));
      if (!ro && doc.body && window.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(doc.body); }
    };
    f.addEventListener('load', fit);
    return () => { f.removeEventListener('load', fit); ro?.disconnect(); };
  }, [mail.html]);

  if (!mail.html) {
    return <div className={`max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-2xl bg-black/20 p-3 text-sm leading-relaxed ${className}`} dir="auto">{mail.body || '(no text)'}</div>;
  }
  return (
    <div className={`max-h-[70vh] overflow-y-auto rounded-2xl bg-white ${className}`}>
      {/* allow-same-origin without allow-scripts: nothing in the email can run, and the page can measure its height. */}
      <iframe ref={frame} title="Email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={HEAD + mail.html} style={{ height }} className="block w-full border-0" />
    </div>
  );
}
