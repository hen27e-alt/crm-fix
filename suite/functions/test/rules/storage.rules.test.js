'use strict';
/**
 * Storage rules tests (need the Storage emulator + Java). Run: npm run test:rules
 * What these prove: only the OWNER uploads content media, within the size and type limits; nobody
 * downloads from a client; and a visitor (the one who fills the lead form) cannot upload anything.
 */
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || process.env.STORAGE_EMULATOR_HOST;
const skip = HOST ? false : 'FIREBASE_STORAGE_EMULATOR_HOST not set - run with `npm run test:rules`';

test('storage.rules', { skip }, async (t) => {
  const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
  const { ref, uploadBytes, getDownloadURL, deleteObject } = require('firebase/storage');
  const [h, p] = String(HOST).replace(/^https?:\/\//, '').split(':');
  const env = await initializeTestEnvironment({
    projectId: 'demo-suite',
    storage: { host: h, port: Number(p), rules: fs.readFileSync(path.join(__dirname, '..', '..', '..', 'storage.rules'), 'utf8') },
  });
  t.after(() => env.cleanup());

  const owner = env.authenticatedContext('owner1', { owner: true }).storage();
  const user = env.authenticatedContext('user1').storage();
  const anon = env.unauthenticatedContext().storage();
  const bytes = (n) => new Uint8Array(n);
  const IMG = 'sites/site1/media/pic.jpg';

  await t.test('the owner uploads an image and a video inside the limits', async () => {
    await assertSucceeds(uploadBytes(ref(owner, IMG), bytes(1000), { contentType: 'image/jpeg' }));
    await assertSucceeds(uploadBytes(ref(owner, 'sites/site1/media/clip.mp4'), bytes(2000), { contentType: 'video/mp4' }));
  });

  await t.test('the owner cannot upload a disallowed type or an oversized file', async () => {
    await assertFails(uploadBytes(ref(owner, 'sites/site1/media/x.svg'), bytes(100), { contentType: 'image/svg+xml' }));
    await assertFails(uploadBytes(ref(owner, 'sites/site1/media/x.exe'), bytes(100), { contentType: 'application/octet-stream' }));
    await assertFails(uploadBytes(ref(owner, 'sites/site1/media/big.jpg'), bytes(9 * 1024 * 1024), { contentType: 'image/jpeg' }));
  });

  await t.test('a signed-in non-owner and an anonymous visitor cannot upload at all', async () => {
    for (const st of [user, anon]) {
      await assertFails(uploadBytes(ref(st, 'sites/site1/media/evil.jpg'), bytes(100), { contentType: 'image/jpeg' }));
      await assertFails(uploadBytes(ref(st, 'leads/attachment.jpg'), bytes(100), { contentType: 'image/jpeg' }));
    }
  });

  await t.test('nobody downloads from a client (signed URLs only), and the owner may clean up', async () => {
    for (const st of [owner, user, anon]) await assertFails(getDownloadURL(ref(st, IMG)));
    await assertFails(deleteObject(ref(user, IMG)));
    await assertSucceeds(deleteObject(ref(owner, IMG)));
  });

  await t.test('paths outside sites/{siteId}/media are denied', async () => {
    await assertFails(uploadBytes(ref(owner, 'random/file.jpg'), bytes(100), { contentType: 'image/jpeg' }));
    await assertFails(uploadBytes(ref(owner, 'sites/site1/other/file.jpg'), bytes(100), { contentType: 'image/jpeg' }));
  });
});
