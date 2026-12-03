'use strict';
/**
 * Playwright tests for the owner panel and the public lead form, against the MOCK backend
 * (suite/web/panel/mock-backend.js). Nothing here touches Firebase or the network.
 *
 * Run:  cd suite/functions && npm run test:e2e
 * Skipped automatically when Playwright or its Chromium build is not installed.
 *
 * Covered: 390x844 and 1280x800, light and dark, no console errors, no horizontal overflow,
 * submit a lead -> it shows up in the inbox, change a status, save a note, the dashboard's honest
 * "not available" block, and the Hebrew iOS push caveat. Screenshots land in SUITE_SCREENS (or a
 * temp folder) and were reviewed by eye.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, loadPlaywright, watchErrors, horizontalOverflow } = require('./helpers');

const pw = loadPlaywright();
let skip = pw ? false : 'playwright is not installed';
if (pw) {
  try {
    if (!fs.existsSync(pw.chromium.executablePath())) skip = 'the Chromium build for playwright is not installed';
  } catch (_) {
    skip = 'the Chromium build for playwright is not installed';
  }
}

const SHOTS = process.env.SUITE_SCREENS || path.join(os.tmpdir(), 'suite-screens');
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

test('panel + lead form (playwright)', { skip, timeout: 240000 }, async (t) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { server, base } = await startServer();
  const browser = await pw.chromium.launch();
  t.after(async () => {
    await browser.close();
    await new Promise((r) => server.close(r));
  });

  const open = async (url, viewport, colorScheme = 'light') => {
    const ctx = await browser.newContext({ viewport, colorScheme, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(base + url, { waitUntil: 'load' });
    return { ctx, page, errors };
  };

  await t.test('the inbox renders on a 390px phone with no console error and no sideways scroll', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', MOBILE);
    await page.waitForSelector('.sui-lead');
    assert.equal(await page.locator('.sui-lead').count(), 3);
    await assert.doesNotReject(page.getByRole('heading', { name: 'פניות', level: 1 }).waitFor());
    assert.ok(await page.locator('.sui-lead h3', { hasText: 'דנה לוי' }).count());
    const ov = await horizontalOverflow(page);
    assert.equal(ov.overflow, false, `horizontal overflow: ${JSON.stringify(ov)}`);
    await page.screenshot({ path: path.join(SHOTS, 'mobile-inbox-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('every interactive target is at least 44px high', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', MOBILE);
    await page.waitForSelector('.sui-lead');
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('.sui-root button, .sui-root a[href], .sui-root select, .sui-root textarea')]
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 20), h: Math.round(el.getBoundingClientRect().height) }))
        .filter((x) => x.h < 44)
    );
    assert.deepEqual(small, [], `targets smaller than 44px: ${JSON.stringify(small)}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('dark mode renders and keeps the same content', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', MOBILE, 'dark');
    await page.waitForSelector('.sui-lead');
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.sui-root')).backgroundColor);
    assert.notEqual(bg, 'rgb(255, 255, 255)', 'dark mode must not stay white');
    await page.screenshot({ path: path.join(SHOTS, 'mobile-inbox-dark.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('filtering by status and by source calls the backend and narrows the list', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', MOBILE);
    await page.waitForSelector('.sui-lead');
    await page.getByRole('button', { name: 'חדש', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.sui-lead').length === 1);
    assert.equal(await page.locator('.sui-lead').count(), 1);
    await page.getByRole('button', { name: 'הכול' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.sui-lead').length === 3);
    await page.locator('#sui-source').selectOption('whatsapp');
    await page.waitForFunction(() => document.querySelectorAll('.sui-lead').length === 1);
    assert.ok(await page.locator('.sui-lead h3', { hasText: 'יוסי כהן' }).count());
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('changing a status and saving a note reach the backend and show a Hebrew toast', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', MOBILE);
    await page.waitForSelector('.sui-lead');
    await page.locator('#st-L1').selectOption('open');
    await page.waitForSelector('.sui-toast[data-show="true"]');
    assert.equal(await page.locator('.sui-toast').textContent(), 'הסטטוס עודכן');
    assert.equal(await page.evaluate(() => window.__suiteMock.leads.find((l) => l.leadId === 'L1').status), 'open');
    await page.locator('[data-note="L1"]').fill('השארתי הודעה בוואטסאפ');
    await page.locator('[data-act="note"][data-lead="L1"]').click();
    await page.waitForFunction(() => document.querySelector('.sui-toast').textContent === 'ההערה נשמרה');
    assert.equal(await page.evaluate(() => window.__suiteMock.leads.find((l) => l.leadId === 'L1').assignedNote), 'השארתי הודעה בוואטסאפ');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('click-to-call and click-to-mail are real links', async () => {
    const { ctx, page } = await open('/panel/?mock=1', MOBILE);
    await page.waitForSelector('.sui-lead');
    const tel = await page.locator('.sui-lead[data-lead="L1"] a[href^="tel:"]').getAttribute('href');
    const mail = await page.locator('.sui-lead[data-lead="L1"] a[href^="mailto:"]').getAttribute('href');
    assert.equal(tel, 'tel:+972521234567');
    assert.equal(mail, 'mailto:dana@example.com');
    await ctx.close();
  });

  await t.test('the dashboard shows real numbers and says plainly what is NOT available', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1&view=dash', DESKTOP);
    await page.waitForSelector('.sui-stats');
    const text = await page.locator('#sui-main').textContent();
    assert.match(text, /זמן תגובה ממוצע/);
    assert.match(text, /מדדי הרשתות החברתיות אינם זמינים/);
    assert.match(text, /מספר הכניסות לאתר אינו נמדד/);
    assert.match(text, /עדיין לא חושב/);
    // the day that was not computed shows a dash, never a zero
    assert.ok(await page.locator('.sui-bar.sui-nodata b', { hasText: '—' }).count());
    const ov = await horizontalOverflow(page);
    assert.equal(ov.overflow, false, JSON.stringify(ov));
    await page.screenshot({ path: path.join(SHOTS, 'desktop-dash-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('the dashboard prints "אין נתון" instead of 0 when a metric has an empty sample', async () => {
    const { ctx, page } = await open('/panel/?mock=1&view=dash', MOBILE, 'dark');
    await page.waitForSelector('.sui-stats');
    await page.evaluate(async () => {
      const b = window.__suiteMock;
      const real = b.call.bind(b);
      b.call = async (name, data) => {
        const out = await real(name, data);
        if (name === 'getMetrics') {
          out.totals.responseAvgSec = null;
          out.totals.responseSampleSize = 0;
          out.totals.winRate = null;
          out.unavailable.push({ metric: 'responseTime', reason: 'אין עדיין פנייה שנענתה בטווח הזה, ולכן אין זמן תגובה. לא מחשבים ממוצע על מדגם ריק.' });
        }
        return out;
      };
      window.__suitePanel.state.metrics = null;
      await window.__suitePanel.go('dash');
    });
    await page.waitForFunction(() => document.querySelector('#sui-main').textContent.includes('אין נתון'));
    const text = await page.locator('#sui-main').textContent();
    assert.match(text, /אין נתון/);
    assert.match(text, /לא מחשבים ממוצע על מדגם ריק/);
    await page.screenshot({ path: path.join(SHOTS, 'mobile-dash-dark.png'), fullPage: true });
    await ctx.close();
  });

  await t.test('settings: the iOS install caveat is spelled out in Hebrew, and push can be switched on', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1&view=settings', MOBILE);
    await page.waitForSelector('[data-act="push-on"]');
    const text = await page.locator('#sui-main').textContent();
    assert.match(text, /באייפון ובאייפד/);
    assert.match(text, /הוספה למסך הבית/);
    assert.match(text, /מגבלה של אפל/);
    await page.locator('[data-act="push-on"]').click();
    await page.waitForFunction(() => document.querySelector('#sui-main').textContent.includes('ההתראות דלוקות'));
    assert.equal(await page.evaluate(() => window.__suiteMock.calls.filter((c) => c.name === 'registerPush').length), 1);
    await page.locator('[data-act="push-off"]').click();
    await page.waitForFunction(() => document.querySelector('#sui-main').textContent.includes('ההתראות כבויות במכשיר הזה'));
    await page.screenshot({ path: path.join(SHOTS, 'mobile-settings-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('on an iPhone that is not installed, push cannot be switched on and the reason is shown', async () => {
    const { ctx, page } = await open('/panel/?mock=1&view=settings&ios=1', MOBILE);
    await page.waitForSelector('[data-act="push-on"]');
    assert.equal(await page.locator('[data-act="push-on"]').isDisabled(), true);
    assert.match(await page.locator('#sui-main').textContent(), /הלוח עוד לא מותקן למסך הבית/);
    await ctx.close();
  });

  await t.test('a signed-out visitor sees only the sign-in screen; a non-owner sees nothing', async () => {
    const a = await open('/panel/?mock=1&signedout=1', MOBILE);
    await a.page.waitForSelector('[data-act="signin"]');
    const outText = await a.page.locator('.sui-root').textContent();
    assert.match(outText, /פתוח לבעל האתר בלבד/);
    assert.ok(!outText.includes('דנה לוי'), 'no lead may be rendered before sign-in');
    assert.equal(await a.page.locator('.sui-lead').count(), 0);
    await a.page.screenshot({ path: path.join(SHOTS, 'mobile-signin-light.png'), fullPage: true });
    await a.ctx.close();

    const b = await open('/panel/?mock=1&denied=1', MOBILE);
    await b.page.waitForSelector('[data-act="signout"]');
    const denText = await b.page.locator('.sui-root').textContent();
    assert.match(denText, /אין הרשאה/);
    assert.ok(!denText.includes('דנה לוי'));
    await b.ctx.close();
  });

  await t.test('the desktop layout uses the side navigation and still fits', async () => {
    const { ctx, page, errors } = await open('/panel/?mock=1', DESKTOP);
    await page.waitForSelector('.sui-lead');
    const sideVisible = await page.evaluate(() => {
      const nav = document.querySelector('.sui-nav');
      return nav ? getComputedStyle(nav).position === 'static' : false;
    });
    assert.equal(sideVisible, true, 'at 1280px the navigation must not be a fixed bottom bar');
    const ov = await horizontalOverflow(page);
    assert.equal(ov.overflow, false, JSON.stringify(ov));
    await page.screenshot({ path: path.join(SHOTS, 'desktop-inbox-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  /* ------------------------------ the lead form ------------------------------ */

  await t.test('the widget refuses a submission with no phone and no email, in Hebrew', async () => {
    const { ctx, page, errors } = await open('/widgets/lead-form-demo.html', MOBILE);
    await page.waitForSelector('.sui-lf-form');
    await page.getByRole('button', { name: 'שליחה' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.sui-lf-err')].some((e) => e.textContent.trim().length > 0));
    assert.match(await page.locator('.sui-lf-form').textContent(), /צריך להשאיר טלפון או אימייל/);
    assert.equal(await page.evaluate(() => window.__sent.length), 0, 'nothing may be posted');
    const ov = await horizontalOverflow(page);
    assert.equal(ov.overflow, false, JSON.stringify(ov));
    await page.screenshot({ path: path.join(SHOTS, 'mobile-form-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('the widget sends the page URL, the UTM and an empty honeypot, and thanks the visitor', async () => {
    const { ctx, page, errors } = await open('/widgets/lead-form-demo.html?utm_source=google&utm_campaign=winter', MOBILE, 'dark');
    await page.waitForSelector('.sui-lf-form');
    await page.locator('input[name="name"]').fill('דנה לוי');
    await page.locator('input[name="phone"]').fill('052-123-4567');
    await page.locator('textarea[name="message"]').fill('אשמח להצעת מחיר');
    await page.getByRole('button', { name: 'שליחה' }).click();
    await page.waitForSelector('.sui-lf-note[data-kind="ok"]');
    const sent = await page.evaluate(() => window.__sent[0]);
    assert.equal(sent.name, 'דנה לוי');
    assert.equal(sent._hp, '', 'the honeypot must stay empty for a human');
    assert.deepEqual(sent.utm, { utm_source: 'google', utm_campaign: 'winter' });
    assert.match(sent.pageUrl, /lead-form-demo\.html/);
    assert.match(await page.locator('.sui-lf-note').textContent(), /תודה/);
    await page.screenshot({ path: path.join(SHOTS, 'mobile-form-dark.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('a server refusal is shown as the server\'s own Hebrew sentence', async () => {
    const { ctx, page } = await open('/widgets/lead-form-demo.html?fail=1', MOBILE);
    await page.locator('input[name="phone"]').fill('0521234567');
    await page.getByRole('button', { name: 'שליחה' }).click();
    await page.waitForSelector('.sui-lf-note[data-kind="bad"]');
    assert.match(await page.locator('.sui-lf-note[data-kind="bad"]').textContent(), /נשלחו יותר מדי פניות/);
    await ctx.close();
  });

  await t.test('END TO END: a lead submitted on the site appears in the owner inbox', async () => {
    const { ctx, page, errors } = await open('/panel/demo.html', MOBILE);
    await page.waitForSelector('.sui-lf-form');
    assert.equal(await page.locator('.sui-lead').count(), 0);
    await page.locator('input[name="name"]').fill('אורי שמש');
    await page.locator('input[name="phone"]').fill('054-765-4321');
    await page.locator('textarea[name="message"]').fill('מתי יש מקום פנוי?');
    await page.getByRole('button', { name: 'שליחה' }).click();
    await page.waitForSelector('.sui-lead');
    assert.equal(await page.locator('.sui-lead').count(), 1);
    const card = await page.locator('.sui-lead').textContent();
    assert.match(card, /אורי שמש/);
    assert.match(card, /מתי יש מקום פנוי\?/);
    assert.match(card, /חדש/);
    await page.locator('.sui-lead select').selectOption('won');
    await page.waitForSelector('.sui-toast[data-show="true"]');
    assert.equal(await page.evaluate(() => window.__suiteMock.leads[0].status), 'won');
    await page.screenshot({ path: path.join(SHOTS, 'mobile-endtoend-light.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('the manifest and the icons are served and sane', async () => {
    const { ctx, page } = await open('/pwa/manifest.webmanifest', DESKTOP);
    const manifest = JSON.parse(await page.locator('body').textContent());
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.dir, 'rtl');
    assert.equal(manifest.lang, 'he');
    assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    for (const i of manifest.icons) {
      const res = await page.request.get(new URL(i.src, page.url()).href);
      assert.equal(res.status(), 200, i.src);
      assert.equal(res.headers()['content-type'], 'image/png');
    }
    await ctx.close();
  });
});
