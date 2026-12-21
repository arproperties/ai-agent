// Where a phone's browser keeps the button that puts a page on the home screen, so the guide can point at it
// (components/portal/GetApp.jsx). No page can press it: Apple gives pages no way to, and Android only a
// question of its own, which is used instead whenever the browser offers it (lib/tenantApp.js).

const APPS = /FBAN|FBAV|FB_IAB|Instagram|Snapchat|TikTok|musical_ly|Line\/|LinkedInApp|Pinterest|GSA\//; // a browser inside another app: it has no such button

/** { tap, at }: which button to press ('share', 'dots', 'menu'), and the corner it is in. tap 'safari' or 'chrome': open the page there first. */
export function addWay(ua, { ipad = /iPad/.test(ua), wide = false } = {}) {
  if (/iPhone|iPod|iPad/.test(ua) || ipad) {
    if (/CriOS/.test(ua)) return { tap: 'share', at: 'top-right' };
    const safari = /Version\/(\d+)/.exec(ua);
    if (!safari || !/Safari\//.test(ua) || APPS.test(ua) || /FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|YaBrowser/.test(ua)) return { tap: 'safari' };
    if (ipad || wide) return { tap: 'share', at: 'top-right' };
    return Number(safari[1]) >= 26 ? { tap: 'dots', at: 'bottom-right' } : { tap: 'share', at: 'bottom' }; // from iOS 26 Share is behind the three dots
  }
  if (APPS.test(ua) || /; wv\)/.test(ua)) return { tap: 'chrome' };
  return /SamsungBrowser/.test(ua) ? { tap: 'menu', at: 'bottom-right' } : { tap: 'dots', at: 'top-right' };
}
