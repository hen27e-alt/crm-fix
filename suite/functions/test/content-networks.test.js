'use strict';
/**
 * The panel's rule table (`suite/web/panel/studio-networks.js`, ESM) must say exactly what the server
 * says (`suite/functions/src/content.js`). This test imports the browser module and compares both the
 * tables and the Hebrew problems they produce over a fixture matrix, so a change on one side fails here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const C = require('../src/content');

const WEB = pathToFileURL(path.join(__dirname, '..', '..', 'web', 'panel', 'studio-networks.js')).href;
const web = () => import(WEB);

test('the network table is identical on both sides', async () => {
  const W = await web();
  assert.deepEqual(Object.keys(W.NETWORKS), Object.keys(C.NETWORKS));
  for (const n of Object.keys(C.NETWORKS)) {
    assert.deepEqual(JSON.parse(JSON.stringify(W.NETWORKS[n])), JSON.parse(JSON.stringify(C.NETWORKS[n])), `network ${n}`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(W.CREATIVE_SIZES)), JSON.parse(JSON.stringify(C.CREATIVE_SIZES)));
  assert.deepEqual([...W.CTAS], [...C.CTAS]);
  assert.deepEqual([...W.STATUSES], [...C.STATUSES]);
  assert.deepEqual([...W.IMAGE_TYPES], [...C.IMAGE_TYPES]);
  assert.deepEqual([...W.VIDEO_TYPES], [...C.VIDEO_TYPES]);
  for (const k of ['maxTitle', 'maxBody', 'maxHeadline', 'maxPrimaryText', 'maxMedia', 'maxImageBytes', 'maxVideoBytes', 'minDim', 'maxDim']) {
    assert.equal(W.LIMITS[k], C.LIMITS[k], `LIMITS.${k}`);
  }
});

const MEDIA = {
  none: [],
  square: [{ kind: 'image', width: 1080, height: 1080 }],
  portrait: [{ kind: 'image', width: 1080, height: 1350 }],
  wide: [{ kind: 'image', width: 1920, height: 1080 }],
  odd: [{ kind: 'image', width: 1000, height: 300 }],
  story: [{ kind: 'video', width: 1080, height: 1920 }],
  landscapeVideo: [{ kind: 'video', width: 1920, height: 1080 }],
  both: [{ kind: 'image', width: 1080, height: 1080 }, { kind: 'video', width: 1080, height: 1920 }],
};
const TEXTS = {
  empty: '',
  short: 'שלום לכולם, פוסט קצר',
  tags: Array.from({ length: 31 }, (_, i) => `#תג${i}`).join(' '),
  tags16: Array.from({ length: 16 }, (_, i) => `#t${i}`).join(' '),
  medium: 'א'.repeat(1500),
  long: 'א'.repeat(2500),
  huge: 'א'.repeat(4500),
};
const TITLES = { none: '', short: 'כותרת קצרה', long: 'א'.repeat(120) };

test('both sides produce the same Hebrew problems for every fixture', async () => {
  const W = await web();
  let cases = 0;
  for (const [mk, media] of Object.entries(MEDIA)) {
    for (const [tk, body] of Object.entries(TEXTS)) {
      for (const [sk, title] of Object.entries(TITLES)) {
        for (const network of Object.keys(C.NETWORKS)) {
          const item = { body, title, media, networks: [network], variants: {} };
          const label = `${network}/${mk}/${tk}/${sk}`;
          assert.deepEqual(W.problemsFor(item, network), C.problemsFor(item, network), label);
          assert.deepEqual(W.noticesFor(item, network), C.noticesFor(item, network), label);
          const w = W.checkTargets(item)[network];
          const s = C.checkTargets(item)[network];
          assert.deepEqual(JSON.parse(JSON.stringify(w)), JSON.parse(JSON.stringify(s)), label);
          cases += 1;
        }
      }
    }
  }
  assert.ok(cases >= 500, `fixture matrix too small: ${cases}`);
});

test('variants are resolved the same way on both sides', async () => {
  const W = await web();
  const item = {
    body: 'משותף',
    title: 'כותרת',
    media: MEDIA.story,
    networks: ['youtube', 'tiktok', 'telegram'],
    variants: { tiktok: { text: 'גרסה לטיקטוק #ריקוד' }, youtube: { title: 'כותרת ליוטיוב' } },
  };
  for (const n of item.networks) assert.deepEqual(W.textFor(item, n), C.textFor(item, n), n);
  assert.deepEqual(JSON.parse(JSON.stringify(W.checkTargets(item))), JSON.parse(JSON.stringify(C.checkTargets(item))));
});

test('shared pure helpers agree: hashtags, aspect ratio, text cleaning', async () => {
  const W = await web();
  for (const s of ['#אחד #שתיים', '# לבד', 'טקסט #tag ועוד#לא', '']) assert.equal(W.countHashtags(s), C.countHashtags(s), s);
  for (const [w, h] of [[1080, 1080], [1080, 1350], [1080, 1920], [1920, 1080], [1000, 300], [0, 0]]) {
    assert.equal(W.aspectOf(w, h), C.aspectOf(w, h), `${w}x${h}`);
  }
  assert.equal(W.cleanText('  שלום\u0007  ', 100), C.cleanText('  שלום\u0007  ', 100));
});

test('esc() escapes everything that could reach innerHTML', async () => {
  const W = await web();
  assert.equal(W.esc('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(W.esc("it's & <b>"), 'it&#39;s &amp; &lt;b&gt;');
  assert.equal(W.esc(null), '');
});

test('checkFile refuses the wrong type and an oversize file, in Hebrew', async () => {
  const W = await web();
  assert.match(W.checkFile({ type: 'application/pdf', size: 10 }), /סוג הקובץ/);
  assert.match(W.checkFile({ type: 'image/jpeg', size: 20 * 1024 * 1024 }), /גדול מהמותר/);
  assert.equal(W.checkFile({ type: 'image/png', size: 1000 }), '');
  assert.equal(W.checkFile({ type: 'video/mp4', size: 1000 }), '');
});
