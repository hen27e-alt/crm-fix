'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const media = require('../src/media');
const { config, fakeFileStore } = require('./helpers/fixtures');

const UID = 'owner';
const codeOf = async (p) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
};

test('validateRefs: metadata comes from Storage, not from the client', async () => {
  const fs = fakeFileStore();
  fs.put('users/owner/media/a.jpg', { size: 1234, contentType: 'image/jpeg' });
  const out = await media.validateRefs({ fileStore: fs, uid: UID, refs: [{ path: 'users/owner/media/a.jpg', contentType: 'video/mp4', size: 99 }], config });
  assert.deepEqual(out, [{ path: 'users/owner/media/a.jpg', contentType: 'image/jpeg', kind: 'image', size: 1234 }]);
});

test('validateRefs: another owner path, a missing file, a bad type and an oversized file are all refused', async () => {
  const fs = fakeFileStore();
  fs.put('users/other/media/a.jpg', { size: 10, contentType: 'image/jpeg' });
  fs.put('users/owner/media/big.mp4', { size: config.mediaMaxVideoBytes + 1, contentType: 'video/mp4' });
  fs.put('users/owner/media/doc.pdf', { size: 10, contentType: 'application/pdf' });
  const bad = async (refs) => (await codeOf(media.validateRefs({ fileStore: fs, uid: UID, refs, config }))) !== null;
  assert.ok(await bad([{ path: 'users/other/media/a.jpg' }]));
  assert.ok(await bad([{ path: 'users/owner/media/nope.jpg' }]));
  assert.ok(await bad([{ path: 'users/owner/media/big.mp4' }]));
  assert.ok(await bad([{ path: 'users/owner/media/doc.pdf' }]));
  assert.ok(await bad([{ path: '../../etc/passwd' }]));
  assert.deepEqual(await media.validateRefs({ fileStore: fs, uid: UID, refs: [], config }), []);
});

test('resolve: signed URL carries an expiry and download returns the bytes', async () => {
  const fs = fakeFileStore();
  fs.put('users/owner/media/v.mp4', { size: 2048, contentType: 'video/mp4' });
  const now = 1_700_000_000_000;
  const [item] = await media.resolve({ fileStore: fs, media: [{ path: 'users/owner/media/v.mp4', kind: 'video', contentType: 'video/mp4', size: 2048 }], config, now });
  assert.match(item.signedUrl, /^https:\/\/storage\.example\//);
  assert.equal(item.expiresAt, now + config.signedUrlMinutes * 60 * 1000);
  assert.ok((await item.download()).length > 0);
});

test('resolve: a file that disappeared is a terminal publish error', async () => {
  const e = await codeOf(media.resolve({ fileStore: fakeFileStore(), media: [{ path: 'users/owner/media/gone.jpg', kind: 'image' }], config }));
  assert.equal(e.name, 'PublishError');
  assert.equal(e.retryable, false);
});

test('kindOf / allowedTypes', () => {
  assert.equal(media.kindOf('image/png'), 'image');
  assert.equal(media.kindOf('video/quicktime'), 'video');
  assert.equal(media.kindOf('text/plain'), null);
  assert.ok(media.allowedTypes().includes('video/mp4'));
});
