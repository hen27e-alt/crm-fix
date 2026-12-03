'use strict';
/**
 * Playwright end-to-end test for the studio panel, against the mock backend
 * (`suite/web/panel/studio-mock.html`). No Firebase, no network, no social API.
 *
 *   node --test test/studio-ui.e2e.js          (needs the global playwright + its chromium)
 *
 * Asserts, at 390x844 and 1280x800, in light and dark: the composer and the per-network previews,
 * a blocked target warning (Instagram with no media) and how it clears, approval, the hand-off to
 * the scheduler, the calendar, the media crop and a real PNG export — plus, on every screen,
 * NO console errors and NO horizontal overflow. Screenshots land in STUDIO_SHOTS (default
 * /tmp/studio-shots) so they can be looked at.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

function loadPlaywright() {
  const candidates = ['playwright', '/node-tools/node_modules/playwright', '/usr/lib/node_modules/playwright'];
  for (const c of candidates) {
    try {
      return createRequire(__filename)(c);
    } catch (_) {
      /* try the next place */
    }
  }
  return null;
}
const playwright = loadPlaywright();
const PANEL = path.join(__dirname, '..', '..', 'web', 'panel');
const SHOTS = process.env.STUDIO_SHOTS || path.join(os.tmpdir(), 'studio-shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'studio-mock.html';
    const file = path.join(PANEL, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PANEL) || !fs.existsSync(file)) {
      res.writeHead(404).end('no');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

/** Everything a page logs that should never happen. Google Fonts is offline here, so it is ignored. */
function watchConsole(page) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/fonts\.googleapis|net::ERR|favicon/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

async function noOverflow(page, where) {
  const over = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    wide: [...document.querySelectorAll('.sst *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).map((el) => `${el.tagName}.${el.className}`).slice(0, 4),
  }));
  assert.ok(over.doc <= 1, `${where}: horizontal overflow of ${over.doc}px`);
  assert.deepEqual(over.wide, [], `${where}: elements past the viewport`);
}

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

const skip = playwright ? false : 'playwright is not installed in this sandbox';

test('studio UI', { skip, concurrency: false }, async (t) => {
  const { server, port } = await serve();
  const browser = await playwright.chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
  });

  const open = async (query = '') => {
    const ctx = await browser.newContext({
      viewport: query.includes('wide') ? { width: 1280, height: 800 } : { width: 390, height: 844 },
      colorScheme: query.includes('dark') ? 'dark' : 'light',
      locale: 'he-IL',
      acceptDownloads: true,
      reducedMotion: 'reduce',
    });
    const page = await ctx.newPage();
    const errors = watchConsole(page);
    await page.goto(`http://127.0.0.1:${port}/studio-mock.html${query.includes('dark') ? '?theme=dark' : ''}`);
    await page.waitForFunction(() => window.__studioReady === true);
    await page.waitForSelector('.sst-tab[data-tab="compose"]');
    return { ctx, page, errors };
  };

  await t.test('mobile 390x844, light: compose, blocked Instagram, approve, schedule, calendar', async () => {
    const { ctx, page, errors } = await open();

    await page.fill('#sst-title', 'טיפול בפרחי באך');
    await page.fill('#sst-body', 'פוסט חדש על טיפול בפרחי באך, עם #בריאות ו#רגיעה.');
    await page.waitForTimeout(250);

    // previews per target
    assert.equal(await page.locator('.sst-prev').count(), 1);
    await page.click('.sst-chip[data-net="telegram"]');
    await page.click('.sst-chip[data-net="instagram"]');
    assert.equal(await page.locator('.sst-prev').count(), 3);
    await shot(page, 'mobile-01-compose');
    await noOverflow(page, 'composer');

    // Instagram with no media is blocked, in Hebrew, before anything is saved
    const blocked = page.locator('.sst-prev[data-net="instagram"] [data-role="blocked"]');
    await blocked.waitFor();
    assert.match(await blocked.innerText(), /אינסטגרם מחייב תמונה או סרטון/);
    assert.ok(await page.locator('.sst-btn[data-act="approve"]').isDisabled(), 'approve must be disabled while a target is blocked');
    await shot(page, 'mobile-02-blocked');

    // per-network variant text
    await page.click('.sst-chip[data-act="vtab"][data-net="telegram"]');
    await page.fill('#sst-variant', 'גרסה קצרה לטלגרם.');
    await page.waitForTimeout(250);
    assert.match(await page.locator('.sst-prev[data-net="telegram"] .sst-prev-text').last().innerText(), /גרסה קצרה לטלגרם/);

    // attach media from the library -> the Instagram blocker clears
    await page.click('.sst-tab[data-tab="media"]');
    await page.waitForSelector('.sst-lib-item');
    await shot(page, 'mobile-03-media');
    await noOverflow(page, 'media');
    await page.locator('.sst-btn[data-act="use"]').nth(1).click(); // the 4:5 portrait
    await page.waitForSelector('.sst-prev');
    assert.equal(await page.locator('.sst-prev[data-net="instagram"] [data-role="blocked"]').count(), 0);

    // approve, then schedule
    await page.click('.sst-btn[data-act="approve"]');
    await page.waitForSelector('.sst-msg--ok');
    assert.match(await page.locator('#sst-msg').innerText(), /אושר/);
    await shot(page, 'mobile-04-approved');

    await page.click('.sst-btn[data-act="open-sched"]');
    await page.waitForSelector('#sst-sched[open]');
    await page.fill('#sst-when', '2026-12-10T10:30');
    await shot(page, 'mobile-05-schedule');
    await page.click('.sst-btn[data-act="do-sched"]');
    await page.waitForSelector('.sst-msg--ok');
    assert.match(await page.locator('#sst-msg').innerText(), /תוזמן/);

    // the calendar shows it, with the status the scheduler reports
    await page.click('.sst-tab[data-tab="calendar"]');
    await page.waitForSelector('.sst-cal');
    await page.locator('.sst-day[data-date="2026-12-10"] .sst-item').first().waitFor();
    const agenda = page.locator('.sst-agenda-i', { hasText: 'פרחי באך' });
    await agenda.first().waitFor();
    assert.match(await agenda.first().innerText(), /10 בדצמבר 2026, 10:30/);
    assert.ok((await page.locator('.sst-agenda-i').count()) >= 2, 'the agenda lists the whole month');
    await shot(page, 'mobile-06-calendar');
    await noOverflow(page, 'calendar');

    await page.click('.sst-chip[data-act="cal-mode"][data-mode="week"]');
    await page.waitForSelector('.sst-week');
    await noOverflow(page, 'calendar week');

    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('desktop 1280x800, dark: creative composer exports a real PNG', async () => {
    const { ctx, page, errors } = await open('wide dark');
    await page.click('.sst-tab[data-tab="creative"]');
    await page.waitForSelector('#sst-cr-canvas[data-ready="1"]');
    await page.fill('#sst-cr-head', 'פרחי באך לשינה טובה');
    await page.fill('#sst-cr-sub', 'טיפול אישי, בלי תרופות, בהתאמה אישית לכל אדם ולכל תקופה בחיים.');
    await page.selectOption('#sst-cr-size', '4:5');
    await page.selectOption('#sst-cr-cta', 'לקביעת תור');
    await page.click('.sst-chip[data-act="cr-preset"][data-preset="night"]');
    await page.waitForSelector('#sst-cr-canvas[data-ready="1"]');
    await page.waitForTimeout(200);
    await shot(page, 'desktop-dark-01-creative');
    await noOverflow(page, 'creative');

    // the canvas really has pixels, and the text never leaves the safe margins
    const painted = await page.evaluate(() => {
      const c = document.querySelector('#sst-cr-canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) ink++;
      return { w: c.width, h: c.height, ink };
    });
    assert.ok(painted.ink > painted.w * painted.h * 0.9, 'the creative canvas is not painted');
    assert.ok(Math.abs(painted.w / painted.h - 1080 / 1350) < 0.02, `wrong aspect: ${painted.w}x${painted.h}`);

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('.sst-btn[data-act="cr-export"]')]);
    assert.equal(download.suggestedFilename(), 'creative-4x5.png');
    fs.mkdirSync(SHOTS, { recursive: true });
    const saved = path.join(SHOTS, 'export-4x5.png');
    await download.saveAs(saved);
    const bytes = fs.readFileSync(saved);
    assert.ok(bytes.length > 10000, `exported PNG is suspiciously small: ${bytes.length}`);
    assert.equal(bytes.slice(1, 4).toString('latin1'), 'PNG');
    assert.equal(bytes.readUInt32BE(16), 1080); // IHDR width
    assert.equal(bytes.readUInt32BE(20), 1350); // IHDR height

    // saving it into the media library adds a reusable item
    const before = await page.locator('.sst-lib-item').count();
    await page.click('.sst-btn[data-act="cr-save"]');
    await page.waitForSelector('.sst-msg--ok');
    await page.click('.sst-tab[data-tab="media"]');
    await page.waitForSelector('.sst-lib-item');
    assert.ok((await page.locator('.sst-lib-item').count()) > before);

    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('desktop 1280x800, light: crop to 9:16 and the calendar month view', async () => {
    const { ctx, page, errors } = await open('wide');
    await page.click('.sst-tab[data-tab="media"]');
    await page.waitForSelector('.sst-lib-item');
    await page.locator('.sst-btn[data-act="crop"]').first().click();
    await page.waitForSelector('#sst-crop-canvas');
    await page.click('.sst-chip[data-act="crop-aspect"][data-aspect="9:16"]');
    await page.waitForTimeout(250);
    const box = await page.evaluate(() => {
      const c = document.querySelector('#sst-crop-canvas');
      return { w: c.width, h: c.height };
    });
    assert.ok(Math.abs(box.w / box.h - 9 / 16) < 0.02, `crop canvas is ${box.w}x${box.h}`);
    await shot(page, 'desktop-light-02-crop');
    await noOverflow(page, 'crop');

    await page.click('.sst-btn[data-act="crop-save"]');
    await page.waitForSelector('.sst-msg--ok');

    await page.click('.sst-tab[data-tab="calendar"]');
    await page.waitForSelector('.sst-cal');
    assert.equal(await page.locator('.sst-day').count(), 42);
    assert.ok((await page.locator('.sst-item').count()) >= 1, 'the seeded scheduled post should appear');
    assert.match(await page.locator('.sst-agenda-i').first().innerText(), /פוסט שתוזמן/);
    assert.equal(await page.locator('.sst-legend-i').count(), 4);
    await shot(page, 'desktop-light-03-calendar');
    await noOverflow(page, 'calendar wide');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await t.test('accessibility basics: labels, 44px targets, focus-visible, one tab selected', async () => {
    const { ctx, page, errors } = await open('wide');
    const unlabelled = await page.evaluate(() =>
      [...document.querySelectorAll('.sst input, .sst select, .sst textarea')].filter((el) => {
        const id = el.id;
        return !(el.getAttribute('aria-label') || (id && document.querySelector(`label[for="${id}"]`)) || el.closest('label'));
      }).length
    );
    assert.equal(unlabelled, 0, 'every control needs a label');
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('.sst button:not(.sst-item)')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && (r.height < 43.5 || r.width < 43.5)).length
    );
    assert.equal(small, 0, 'tap targets must be at least 44px');
    assert.equal(await page.locator('.sst-tab[aria-selected="true"]').count(), 1);
    await page.keyboard.press('Tab');
    const outlined = await page.evaluate(() => {
      const el = document.activeElement;
      return el && el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none';
    });
    assert.ok(outlined, 'the focused control must show a visible outline');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
});
