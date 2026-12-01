'use strict';
/**
 * Storage rules tests (need the Storage emulator + Java).  Run: npm run test:rules
 * They prove the upload limits are enforced by the RULES too, not only by the function:
 * owner-only path, allowed MIME types, size caps, no client reads (signed URLs only).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || process.env.STORAGE_EMULATOR_HOST;
const skip = HOST ? false : 'storage emulator not running - use `npm run test:rules`';

test('storage.rules', { skip }, async (t) => {
  const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
  const { ref, uploadBytes, getBytes, deleteObject } = require('firebase/storage');
  const [h, p] = String(HOST).replace(/^https?:\/\//, '').split(':');
  const env = await initializeTestEnvironment({
    projectId: 'demo-scheduler',
    storage: { host: h, port: Number(p), rules: fs.readFileSync(path.join(__dirname, '..', '..', '..', 'storage.rules'), 'utf8') },
  });
  t.after(() => env.cleanup());

  const owner = env.authenticatedContext('owner').storage();
  const intruder = env.authenticatedContext('intruder').storage();
  const anon = env.unauthenticatedContext().storage();
  const bytes = (n) => new Uint8Array(n);

  await t.test('the owner uploads an image and a video to their own path', async () => {
    await assertSucceeds(uploadBytes(ref(owner, 'users/owner/media/a.jpg'), bytes(1000), { contentType: 'image/jpeg' }));
    await assertSucceeds(uploadBytes(ref(owner, 'users/owner/media/v.mp4'), bytes(1000), { contentType: 'video/mp4' }));
    await assertSucceeds(deleteObject(ref(owner, 'users/owner/media/a.jpg')));
  });

  await t.test('a disallowed MIME type, an oversized file and a file outside the media folder are refused', async () => {
    await assertFails(uploadBytes(ref(owner, 'users/owner/media/x.pdf'), bytes(100), { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(owner, 'users/owner/media/x.svg'), bytes(100), { contentType: 'image/svg+xml' }));
    await assertFails(uploadBytes(ref(owner, 'users/owner/media/huge.jpg'), bytes(9 * 1024 * 1024), { contentType: 'image/jpeg' }));
    await assertFails(uploadBytes(ref(owner, 'users/owner/secrets/x.jpg'), bytes(10), { contentType: 'image/jpeg' }));
    await assertFails(uploadBytes(ref(owner, 'anything.jpg'), bytes(10), { contentType: 'image/jpeg' }));
  });

  await t.test('another user and an anonymous visitor cannot touch the owner path', async () => {
    for (const st of [intruder, anon]) {
      await assertFails(uploadBytes(ref(st, 'users/owner/media/b.jpg'), bytes(10), { contentType: 'image/jpeg' }));
      await assertFails(deleteObject(ref(st, 'users/owner/media/v.mp4')));
    }
  });

  await t.test('nobody READS from a client: the networks get a signed URL instead', async () => {
    for (const st of [owner, intruder, anon]) await assertFails(getBytes(ref(st, 'users/owner/media/v.mp4')));
    assert.ok(true);
  });
});
