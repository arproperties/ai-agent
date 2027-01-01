// What the office sees meanwhile: the staff map at a phone's size, one picture a second. node map.mjs <folder> <seconds>
import { chromium } from 'playwright';
const [dir, secs] = [process.argv[2], Number(process.argv[3])];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 720 / 412, isMobile: true, hasTouch: true });
page.on('pageerror', (e) => console.log('page:', e.message));
await page.goto('http://localhost:8080/');
await page.fill('input[type=email]', 'boss@example.com'); await page.fill('input[type=password]', 'made-up-for-the-film-1'); await page.keyboard.press('Enter');
await page.waitForTimeout(4000); await page.goto('http://localhost:8080/?leasing=crew'); await page.waitForTimeout(3000);
await page.getByRole('button', { name: /^(Not now|OK)$/ }).first().click({ timeout: 8000 }).catch(() => {}); // the question about notices
await page.screenshot({ path: `${dir}/../map-crew.png` });
await page.getByRole('button', { name: 'Where', exact: true }).first().click(); await page.waitForTimeout(9000);
await page.screenshot({ path: `${dir}/../map-up.png` }); console.log('map is up');
for (let i = 0; i < secs; i++) { const t = Date.now(); await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.png` }); await page.waitForTimeout(Math.max(0, 1000 - (Date.now() - t))); }
await browser.close();
