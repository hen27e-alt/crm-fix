'use strict';
/**
 * Adapter tests. Every HTTP call is answered by `fakeHttp`, which throws on any route a test did not
 * declare - so a test that accidentally pointed at a real network would fail, not post.
 *
 * These tests prove that the code does what the VERIFY-WITH-DOCS constants in each adapter SAY.
 * They do not, and cannot, prove that the networks' APIs actually behave that way: nothing here was
 * verified against documentation (the sandbox had no network access to it).
 */
process.env.META_APP_ID = 'APPID';
process.env.META_APP_SECRET = 'APPSECRET';
process.env.GOOGLE_CLIENT_ID = 'GID';
process.env.GOOGLE_CLIENT_SECRET = 'GSECRET';
process.env.TIKTOK_CLIENT_KEY = 'TTKEY';
process.env.TIKTOK_CLIENT_SECRET = 'TTSECRET';

const test = require('node:test');
const assert = require('node:assert/strict');
const { config, fakeHttp, sleep } = require('./helpers/fixtures');
const providers = require('../src/providers');
const { PUB } = require('../src/errors');

const NOW = 1_700_000_000_000;
const HOUR = 3600_000;
const image = { kind: 'image', contentType: 'image/jpeg', size: 1000, signedUrl: 'https://storage.example/a.jpg?sig=1', download: async () => Buffer.alloc(10, 1) };
const video = { kind: 'video', contentType: 'video/mp4', size: 2048, signedUrl: 'https://storage.example/v.mp4?sig=1', download: async () => Buffer.alloc(2048, 2) };
const grab = async (p) => {
  try {
    return { value: await p };
  } catch (e) {
    return { err: e };
  }
};
const body = (calls, re) => {
  const c = calls.find((x) => re.test(String(x.url)));
  return c ? new URL(String(c.url)).searchParams : null;
};

// ───────────────────────────── Facebook ─────────────────────────────
test('facebook: a text post far in the future is handed to Facebook with scheduled_publish_time', async () => {
  const { http, calls } = fakeHttp([{ method: 'POST', url: /\/feed\?/, reply: { json: { id: '555_999' } } }]);
  const out = await providers.facebook.publish({ post: { text: 'שלום' }, account: { externalId: '555' }, token: 'PT', media: [], http, sleep, now: NOW, plannedPublishAt: NOW + 2 * HOUR, config });
  assert.deepEqual({ id: out.externalId, state: out.state }, { id: '555_999', state: 'scheduled' });
  const q = body(calls, /\/feed\?/);
  assert.equal(q.get('message'), 'שלום');
  assert.equal(q.get('published'), 'false');
  assert.equal(q.get('scheduled_publish_time'), String(Math.floor((NOW + 2 * HOUR) / 1000)));
  assert.equal(q.get('access_token'), 'PT');
  assert.ok(q.get('appsecret_proof'), 'appsecret_proof is sent (M9)');
});

test('facebook: a due post is published immediately, a photo goes to /photos and a video to graph-video', async () => {
  const now = fakeHttp([{ method: 'POST', url: /\/feed\?/, reply: { json: { id: 'a' } } }]);
  const out = await providers.facebook.publish({ post: { text: 'x' }, account: { externalId: '1' }, token: 'T', media: [], http: now.http, sleep, now: NOW, plannedPublishAt: NOW, config });
  assert.equal(out.state, 'published');
  assert.equal(body(now.calls, /\/feed\?/).get('published'), null);

  const ph = fakeHttp([{ method: 'POST', url: /\/photos\?/, reply: { json: { id: 'ph', post_id: '1_2' } } }]);
  const p = await providers.facebook.publish({ post: { text: 'cap' }, account: { externalId: '1' }, token: 'T', media: [image], http: ph.http, sleep, now: NOW, plannedPublishAt: NOW, config });
  assert.equal(p.externalId, '1_2', 'post_id is preferred over the photo id');
  assert.equal(body(ph.calls, /\/photos\?/).get('url'), image.signedUrl);

  const vi = fakeHttp([{ method: 'POST', url: /graph-video\.facebook\.com.*\/videos\?/, reply: { json: { id: 'vid1' } } }]);
  const v = await providers.facebook.publish({ post: { text: 'desc' }, account: { externalId: '1' }, token: 'T', media: [video], http: vi.http, sleep, now: NOW, plannedPublishAt: NOW, config });
  assert.equal(v.externalId, 'vid1');
  assert.equal(body(vi.calls, /\/videos\?/).get('file_url'), video.signedUrl);
});

test('facebook: an expired token is terminal, a rate limit and a 500 are retryable', async () => {
  const cases = [
    [{ status: 400, json: { error: { code: 190, error_subcode: 460 } } }, false, PUB.authExpired],
    [{ status: 400, json: { error: { code: 4 } } }, true, PUB.rateLimited],
    [{ status: 500, json: {} }, true, PUB.transient],
    [{ status: 400, json: { error: { code: 100 } } }, false, PUB.rejected],
    [{ throw: 'timeout' }, true, PUB.transient],
  ];
  for (const [reply, retryable, hebrew] of cases) {
    const { http } = fakeHttp([{ method: 'POST', url: /\/feed\?/, reply }]);
    const { err } = await grab(providers.facebook.publish({ post: { text: 'x' }, account: { externalId: '1' }, token: 'T', media: [], http, sleep, now: NOW, plannedPublishAt: NOW, config }));
    assert.equal(err.name, 'PublishError', JSON.stringify(reply));
    assert.equal(err.retryable, retryable, JSON.stringify(reply));
    assert.equal(err.hebrew, hebrew, JSON.stringify(reply));
  }
});

// ───────────────────────────── Instagram ─────────────────────────────
test('instagram: container -> status -> publish, video uses media_type REELS', async () => {
  let polls = 0;
  const { http, calls } = fakeHttp([
    { method: 'POST', url: /\/media\?/, reply: { json: { id: 'CONT1' } } },
    {
      method: 'GET',
      url: /\/CONT1\?/,
      reply: () => ({ json: { status_code: ++polls < 2 ? 'IN_PROGRESS' : 'FINISHED' } }),
    },
    { method: 'POST', url: /\/media_publish\?/, reply: { json: { id: 'IGPOST1' } } },
  ]);
  const out = await providers.instagram.publish({ post: { text: 'כיתוב' }, account: { externalId: 'IG1' }, token: 'PT', media: [video], http, sleep, now: NOW, config, idemKey: 'k' });
  assert.deepEqual({ id: out.externalId, state: out.state }, { id: 'IGPOST1', state: 'published' });
  assert.equal(body(calls, /\/media\?/).get('media_type'), 'REELS');
  assert.equal(body(calls, /\/media\?/).get('video_url'), video.signedUrl);
  assert.equal(body(calls, /\/media_publish\?/).get('creation_id'), 'CONT1');
  assert.equal(polls, 2, 'it waits for FINISHED');
});

test('instagram: an image container sends image_url and no media_type', async () => {
  const { http, calls } = fakeHttp([
    { method: 'POST', url: /\/media\?/, reply: { json: { id: 'C' } } },
    { method: 'GET', url: /\/C\?/, reply: { json: { status_code: 'FINISHED' } } },
    { method: 'POST', url: /\/media_publish\?/, reply: { json: { id: 'P' } } },
  ]);
  await providers.instagram.publish({ post: { text: '' }, account: { externalId: 'IG1' }, token: 'T', media: [image], http, sleep, now: NOW, config });
  assert.equal(body(calls, /\/media\?/).get('image_url'), image.signedUrl);
  assert.equal(body(calls, /\/media\?/).get('media_type'), null);
});

test('instagram: a container in ERROR is terminal; a container stuck in IN_PROGRESS is retryable', async () => {
  const bad = fakeHttp([
    { method: 'POST', url: /\/media\?/, reply: { json: { id: 'C' } } },
    { method: 'GET', url: /\/C\?/, reply: { json: { status_code: 'ERROR' } } },
  ]);
  const e1 = await grab(providers.instagram.publish({ post: { text: '' }, account: { externalId: 'IG' }, token: 'T', media: [image], http: bad.http, sleep, now: NOW, config }));
  assert.equal(e1.err.retryable, false);
  assert.equal(e1.err.hebrew, PUB.mediaRejected);

  const slow = fakeHttp([
    { method: 'POST', url: /\/media\?/, reply: { json: { id: 'C' } } },
    { method: 'GET', url: /\/C\?/, reply: { json: { status_code: 'IN_PROGRESS' } } },
  ]);
  const e2 = await grab(providers.instagram.publish({ post: { text: '' }, account: { externalId: 'IG' }, token: 'T', media: [image], http: slow.http, sleep, now: NOW, config }));
  assert.equal(e2.err.retryable, true);
});

// ───────────────────────────── YouTube ─────────────────────────────
test('youtube: resumable init carries publishAt + privacyStatus private, then the bytes are PUT', async () => {
  const { http, calls } = fakeHttp([
    { method: 'POST', url: /upload\/youtube\/v3\/videos/, reply: { status: 200, headers: { location: 'https://upload.example/session/1' }, json: {} } },
    { method: 'PUT', url: 'https://upload.example/session/1', reply: { json: { id: 'VID123' } } },
  ]);
  const out = await providers.youtube.publish({ post: { title: 'כותרת', text: 'תיאור' }, account: { externalId: 'ch' }, token: 'AT', media: [video], http, sleep, now: NOW, plannedPublishAt: NOW + 2 * HOUR, config });
  assert.deepEqual({ id: out.externalId, state: out.state }, { id: 'VID123', state: 'scheduled' });
  const init = JSON.parse(calls[0].body);
  assert.equal(init.snippet.title, 'כותרת');
  assert.equal(init.status.privacyStatus, 'private');
  assert.equal(init.status.publishAt, new Date(NOW + 2 * HOUR).toISOString());
  assert.equal(calls[0].headers['X-Upload-Content-Length'], '2048');
  assert.equal(calls[1].body.length, 2048);
});

test('youtube: a due upload has no publishAt and uses the configured default privacy', async () => {
  const { http, calls } = fakeHttp([
    { method: 'POST', url: /upload\/youtube/, reply: { headers: { location: 'https://upload.example/s' }, json: {} } },
    { method: 'PUT', url: 'https://upload.example/s', reply: { json: { id: 'V' } } },
  ]);
  const out = await providers.youtube.publish({ post: { text: 'שורה ראשונה\nעוד' }, account: {}, token: 'AT', media: [video], http, sleep, now: NOW, plannedPublishAt: NOW, config });
  const init = JSON.parse(calls[0].body);
  assert.equal(init.status.publishAt, undefined);
  assert.equal(init.status.privacyStatus, 'private');
  assert.equal(init.snippet.title, 'שורה ראשונה', 'the title falls back to the first line of the text');
  assert.equal(out.state, 'published');
  assert.match(out.note, /אימות/);
});

test('youtube: quota is retryable, a revoked token is terminal, a missing Location is retryable', async () => {
  const q = fakeHttp([{ method: 'POST', url: /upload\/youtube/, reply: { status: 403, json: { error: { errors: [{ reason: 'quotaExceeded' }] } } } }]);
  const e1 = await grab(providers.youtube.publish({ post: { text: 'x' }, account: {}, token: 'T', media: [video], http: q.http, sleep, now: NOW, plannedPublishAt: NOW, config }));
  assert.equal(e1.err.retryable, true);
  assert.equal(e1.err.hebrew, PUB.quota);

  const u = fakeHttp([{ method: 'POST', url: /upload\/youtube/, reply: { status: 401, json: { error: { message: 'Invalid Credentials' } } } }]);
  const e2 = await grab(providers.youtube.publish({ post: { text: 'x' }, account: {}, token: 'T', media: [video], http: u.http, sleep, now: NOW, plannedPublishAt: NOW, config }));
  assert.equal(e2.err.retryable, false);
  assert.equal(e2.err.hebrew, PUB.authExpired);

  const n = fakeHttp([{ method: 'POST', url: /upload\/youtube/, reply: { status: 200, json: {} } }]);
  const e3 = await grab(providers.youtube.publish({ post: { text: 'x' }, account: {}, token: 'T', media: [video], http: n.http, sleep, now: NOW, plannedPublishAt: NOW, config }));
  assert.equal(e3.err.retryable, true);
});

test('youtube: code exchange demands a refresh token; refresh returns a new access token', async () => {
  const ok = fakeHttp([{ method: 'POST', url: 'oauth2.googleapis.com/token', reply: { json: { access_token: 'A', refresh_token: 'R', expires_in: 3600, scope: 's' } } }]);
  const t = await providers.youtube.exchangeCode({ http: ok.http, code: 'c', redirectUri: 'https://x/cb' });
  assert.equal(t.refreshToken, 'R');
  assert.ok(t.expiresAt > Date.now());

  const noR = fakeHttp([{ method: 'POST', url: 'oauth2.googleapis.com/token', reply: { json: { access_token: 'A', expires_in: 3600 } } }]);
  assert.equal((await grab(providers.youtube.exchangeCode({ http: noR.http, code: 'c', redirectUri: 'https://x/cb' }))).err.code, 'yt_no_refresh_token');

  const rf = fakeHttp([{ method: 'POST', url: 'oauth2.googleapis.com/token', reply: { json: { access_token: 'A2', expires_in: 1800 } } }]);
  const r = await providers.youtube.refresh({ http: rf.http, refreshToken: 'R', now: NOW });
  assert.deepEqual(r, { accessToken: 'A2', refreshToken: null, expiresAt: NOW + 1_800_000 });
});

// ───────────────────────────── TikTok ─────────────────────────────
test('tiktok: init (FILE_UPLOAD) -> PUT bytes -> status, and SELF_ONLY is reported in the note', async () => {
  let polls = 0;
  const { http, calls } = fakeHttp([
    { method: 'POST', url: '/v2/post/publish/video/init/', reply: { json: { data: { publish_id: 'PUB1', upload_url: 'https://tt.example/up/1' } } } },
    { method: 'PUT', url: 'https://tt.example/up/1', reply: { status: 201, text: '' } },
    { method: 'POST', url: '/v2/post/publish/status/fetch/', reply: () => ({ json: { data: { status: ++polls < 2 ? 'PROCESSING_UPLOAD' : 'PUBLISH_COMPLETE', publicaly_available_post_id: ['TTPOST'] } } }) },
  ]);
  const out = await providers.tiktok.publish({ post: { title: 'כותרת' }, account: { externalId: 'open1' }, token: 'AT', media: [video], http, sleep, now: NOW, config });
  assert.deepEqual({ id: out.externalId, state: out.state }, { id: 'TTPOST', state: 'published' });
  const init = JSON.parse(calls[0].body);
  assert.equal(init.post_info.privacy_level, 'SELF_ONLY');
  assert.equal(init.source_info.source, 'FILE_UPLOAD');
  assert.equal(init.source_info.video_size, 2048);
  assert.equal(calls[1].headers['Content-Range'], 'bytes 0-2047/2048');
  assert.match(out.note, /SELF_ONLY/);
});

test('tiktok: a video still processing is reported as processing and NEVER re-sent', async () => {
  const { http } = fakeHttp([
    { method: 'POST', url: '/video/init/', reply: { json: { data: { publish_id: 'P', upload_url: 'https://tt.example/u' } } } },
    { method: 'PUT', url: 'https://tt.example/u', reply: { status: 200 } },
    { method: 'POST', url: '/status/fetch/', reply: { json: { data: { status: 'PROCESSING_UPLOAD' } } } },
  ]);
  const out = await providers.tiktok.publish({ post: { title: 't' }, account: { externalId: 'o' }, token: 'AT', media: [video], http, sleep, now: NOW, config });
  assert.equal(out.state, 'processing');
  assert.equal(out.externalId, 'P');
});

test('tiktok: FAILED is terminal, an invalid token is terminal, a rate limit is retryable', async () => {
  const f = fakeHttp([
    { method: 'POST', url: '/video/init/', reply: { json: { data: { publish_id: 'P', upload_url: 'https://tt.example/u' } } } },
    { method: 'PUT', url: 'https://tt.example/u', reply: { status: 200 } },
    { method: 'POST', url: '/status/fetch/', reply: { json: { data: { status: 'FAILED', fail_reason: 'picture_size_check_failed' } } } },
  ]);
  const e1 = await grab(providers.tiktok.publish({ post: { title: 't' }, account: { externalId: 'o' }, token: 'T', media: [video], http: f.http, sleep, now: NOW, config }));
  assert.equal(e1.err.retryable, false);

  const bad = fakeHttp([{ method: 'POST', url: '/video/init/', reply: { status: 401, json: { error: { code: 'access_token_invalid' } } } }]);
  const e2 = await grab(providers.tiktok.publish({ post: { title: 't' }, account: { externalId: 'o' }, token: 'T', media: [video], http: bad.http, sleep, now: NOW, config }));
  assert.equal(e2.err.hebrew, PUB.authExpired);

  const rate = fakeHttp([{ method: 'POST', url: '/video/init/', reply: { status: 429, json: { error: { code: 'rate_limit_exceeded' } } } }]);
  const e3 = await grab(providers.tiktok.publish({ post: { title: 't' }, account: { externalId: 'o' }, token: 'T', media: [video], http: rate.http, sleep, now: NOW, config }));
  assert.equal(e3.err.retryable, true);
});

test('tiktok: the rotating refresh token is returned so the caller can store it', async () => {
  const { http } = fakeHttp([{ method: 'POST', url: '/v2/oauth/token/', reply: { json: { access_token: 'A2', refresh_token: 'R2', expires_in: 86400 } } }]);
  assert.deepEqual(await providers.tiktok.refresh({ http, refreshToken: 'R1', now: NOW }), { accessToken: 'A2', refreshToken: 'R2', expiresAt: NOW + 86_400_000 });
});

// ───────────────────────────── Telegram ─────────────────────────────
test('telegram: text, photo and video use the three methods and return the message id', async () => {
  for (const [media, method, field] of [
    [[], 'sendMessage', 'text'],
    [[image], 'sendPhoto', 'photo'],
    [[video], 'sendVideo', 'video'],
  ]) {
    const { http, calls } = fakeHttp([{ method: 'POST', url: new RegExp('/' + method + '$'), reply: { json: { ok: true, result: { message_id: 42 } } } }]);
    const out = await providers.telegram.publish({ post: { text: 'שלום' }, account: { externalId: '@chan' }, token: '123456:ABCDEFGHIJKLMNOPQRSTU', media, http, sleep, now: NOW, config });
    assert.equal(out.externalId, '42');
    const sent = JSON.parse(calls[0].body);
    assert.equal(sent.chat_id, '@chan');
    assert.ok(sent[field], method + ' sends ' + field);
    assert.ok(!String(calls[0].url).includes('ABCDEFGHIJKLMNOPQRSTU') === false, 'the bot token is in the URL, as Telegram requires');
  }
});

test('telegram: ok:false with 403 is terminal, 429 is retryable', async () => {
  const kicked = fakeHttp([{ method: 'POST', url: /sendMessage/, reply: { status: 403, json: { ok: false, error_code: 403, description: 'bot was kicked' } } }]);
  const e1 = await grab(providers.telegram.publish({ post: { text: 'x' }, account: { externalId: '1' }, token: 'T', media: [], http: kicked.http, sleep, now: NOW, config }));
  assert.equal(e1.err.retryable, false);
  assert.equal(e1.err.hebrew, PUB.authExpired);

  const rate = fakeHttp([{ method: 'POST', url: /sendMessage/, reply: { status: 429, json: { ok: false, error_code: 429, parameters: { retry_after: 30 } } } }]);
  const e2 = await grab(providers.telegram.publish({ post: { text: 'x' }, account: { externalId: '1' }, token: 'T', media: [], http: rate.http, sleep, now: NOW, config }));
  assert.equal(e2.err.retryable, true);
});

test('telegram: verifyBotToken rejects a malformed token without calling Telegram', async () => {
  const { http, calls } = fakeHttp([{ method: 'GET', url: /getMe/, reply: { json: { ok: true, result: { username: 'mybot', id: 1 } } } }]);
  assert.equal((await grab(providers.telegram.verifyBotToken({ http, botToken: 'not-a-token' }))).err.code, 'invalid-argument');
  assert.equal(calls.length, 0);
  assert.deepEqual(await providers.telegram.verifyBotToken({ http, botToken: '123456:ABCDEFGHIJKLMNOPQRSTU' }), { username: 'mybot', botId: '1' });
});

// ───────────────────────────── registry ─────────────────────────────
test('every adapter exposes the same interface', () => {
  for (const name of providers.networks()) {
    const p = providers.getProvider(name);
    assert.equal(p.network, name);
    assert.equal(typeof p.validateTarget, 'function');
    assert.equal(typeof p.publish, 'function');
    assert.ok(Array.isArray(p.mediaKinds) && p.mediaKinds.length);
    assert.ok(p.nativeSchedule === null || typeof p.nativeSchedule.handoffMs === 'number');
    assert.ok(p.refresh === null || typeof p.refresh === 'function');
  }
  assert.equal(providers.getProvider('myspace'), null);
  assert.deepEqual(
    providers.allSecrets().map((s) => s.name).sort(),
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'META_APP_ID', 'META_APP_SECRET', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET']
  );
});

test('meta: authorizeUrl asks for the documented scopes and carries the state', () => {
  const u = new URL(require('../src/providers/meta').authorizeUrl({ appId: 'A', redirectUri: 'https://x/cb', state: 'st' }));
  assert.equal(u.origin + u.pathname, 'https://www.facebook.com/v21.0/dialog/oauth');
  assert.equal(u.searchParams.get('state'), 'st');
  assert.ok(u.searchParams.get('scope').includes('instagram_content_publish'));
  const y = new URL(providers.youtube.authorizeUrl({ clientId: 'G', redirectUri: 'https://x/cb', state: 's' }));
  assert.equal(y.searchParams.get('access_type'), 'offline', 'offline access is what yields a refresh token');
  const t = new URL(providers.tiktok.authorizeUrl({ clientKey: 'K', redirectUri: 'https://x/cb', state: 's' }));
  assert.equal(t.searchParams.get('client_key'), 'K', 'TikTok uses client_key, not client_id');
});
