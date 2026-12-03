'use strict';
/**
 * Firestore rules tests for the suite (need the Firestore emulator + Java).
 * Run:  npm run test:rules
 * Without FIRESTORE_EMULATOR_HOST the whole file is skipped, so `npm test` stays offline-safe.
 *
 * What these prove:
 *   * the owner — by the custom claim OR by the owners/{uid} document — reads leads, conversations,
 *     messages, content, metrics and sites;
 *   * NOBODY writes any of those from a client, the owner included (every write is a callable);
 *   * push tokens, the per-IP counters and the dedupe hashes are invisible to EVERY client;
 *   * another signed-in user and an anonymous visitor get nothing at all;
 *   * the exact queries the panel runs are allowed.
 */
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const skip = HOST ? false : 'FIRESTORE_EMULATOR_HOST not set - run with `npm run test:rules` (needs Java + firebase-tools)';

test('firestore.rules', { skip }, async (t) => {
  const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
  const { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, orderBy, limit, Timestamp } = require('firebase/firestore');
  const [h, p] = HOST.split(':');
  const env = await initializeTestEnvironment({
    projectId: 'demo-suite',
    firestore: { host: h, port: Number(p), rules: fs.readFileSync(path.join(__dirname, '..', '..', '..', 'firestore.rules'), 'utf8') },
  });
  t.after(() => env.cleanup());

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'owners/owner2'), { email: 'o@x.co', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'leads/l1'), { siteId: 'site1', source: 'form', status: 'new', name: 'דנה', phone: '+972521234567', createdAt: Timestamp.now(), ipHash: 'abc' });
    await setDoc(doc(db, 'leads/l2'), { siteId: 'site1', source: 'whatsapp', status: 'won', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'conversations/c1'), { siteId: 'site1', channel: 'telegram', unread: 2, lastAt: Timestamp.now() });
    await setDoc(doc(db, 'conversations/c1/messages/m1'), { dir: 'in', text: 'שלום', by: 'user', at: Timestamp.now() });
    await setDoc(doc(db, 'content/i1'), { siteId: 'site1', kind: 'post', title: 'פוסט', status: 'draft' });
    await setDoc(doc(db, 'metrics/site1'), { siteId: 'site1' });
    await setDoc(doc(db, 'metrics/site1/daily/2026-12-01'), { date: '2026-12-01', leads: 2, conversations: 1 });
    await setDoc(doc(db, 'sites/site1'), { name: 'אתר', color: '#2f6f5e' });
    await setDoc(doc(db, 'push/owner1/tokens/t1'), { token: 'secret-fcm-token', platform: 'web' });
    await setDoc(doc(db, 'rateLimits/ip-h-abc-2026-12-01T10'), { n: 3 });
    await setDoc(doc(db, 'leadDedupe/deadbeef'), { leadId: 'l1', at: Timestamp.now() });
    await setDoc(doc(db, 'somethingElse/x'), { a: 1 });
  });

  // The owner, two ways: the custom claim, and the owners/{uid} document.
  const ownerClaim = env.authenticatedContext('owner1', { owner: true }).firestore();
  const ownerDoc = env.authenticatedContext('owner2').firestore();
  const intruder = env.authenticatedContext('intruder').firestore();
  const anon = env.unauthenticatedContext().firestore();

  await t.test('the owner reads leads, conversations, messages, content, metrics and sites', async () => {
    for (const db of [ownerClaim, ownerDoc]) {
      await assertSucceeds(getDoc(doc(db, 'leads/l1')));
      await assertSucceeds(getDocs(collection(db, 'leads')));
      await assertSucceeds(getDoc(doc(db, 'conversations/c1')));
      await assertSucceeds(getDocs(collection(db, 'conversations/c1/messages')));
      await assertSucceeds(getDoc(doc(db, 'content/i1')));
      await assertSucceeds(getDoc(doc(db, 'metrics/site1/daily/2026-12-01')));
      await assertSucceeds(getDoc(doc(db, 'sites/site1')));
    }
  });

  await t.test('the exact queries the panel runs are allowed', async () => {
    const q = (...parts) => getDocs(query(collection(ownerClaim, 'leads'), ...parts));
    await assertSucceeds(q(where('siteId', '==', 'site1'), orderBy('createdAt', 'desc'), limit(50)));
    await assertSucceeds(q(where('siteId', '==', 'site1'), where('status', '==', 'new'), orderBy('createdAt', 'desc'), limit(50)));
    await assertSucceeds(q(where('siteId', '==', 'site1'), where('source', '==', 'whatsapp'), orderBy('createdAt', 'desc'), limit(50)));
    await assertSucceeds(getDocs(query(collection(ownerClaim, 'conversations'), where('siteId', '==', 'site1'), orderBy('lastAt', 'desc'), limit(30))));
  });

  await t.test('the OWNER cannot write a lead, its status or its note from the client', async () => {
    await assertFails(setDoc(doc(ownerClaim, 'leads/l3'), { siteId: 'site1', status: 'new' }));
    await assertFails(updateDoc(doc(ownerClaim, 'leads/l1'), { status: 'won' }));
    await assertFails(updateDoc(doc(ownerClaim, 'leads/l1'), { assignedNote: 'התקשרתי' }));
    await assertFails(deleteDoc(doc(ownerClaim, 'leads/l1')));
  });

  await t.test('the owner cannot write conversations, messages, content, metrics or site settings', async () => {
    await assertFails(setDoc(doc(ownerClaim, 'conversations/c2'), { siteId: 'site1', channel: 'web' }));
    await assertFails(updateDoc(doc(ownerClaim, 'conversations/c1'), { unread: 0 }));
    await assertFails(setDoc(doc(ownerClaim, 'conversations/c1/messages/m2'), { dir: 'out', text: 'היי', by: 'human' }));
    await assertFails(setDoc(doc(ownerClaim, 'content/i2'), { siteId: 'site1', kind: 'post' }));
    await assertFails(updateDoc(doc(ownerClaim, 'content/i1'), { status: 'published' }));
    await assertFails(setDoc(doc(ownerClaim, 'metrics/site1/daily/2026-12-02'), { leads: 999 }));
    await assertFails(updateDoc(doc(ownerClaim, 'metrics/site1/daily/2026-12-01'), { leads: 999 }));
    await assertFails(setDoc(doc(ownerClaim, 'sites/site1'), { name: 'אחר' }));
    await assertFails(setDoc(doc(ownerClaim, 'owners/intruder'), { email: 'x' }));
  });

  await t.test('PUSH TOKENS, the IP counters and the dedupe hashes are invisible to every client', async () => {
    for (const db of [ownerClaim, ownerDoc, intruder, anon]) {
      await assertFails(getDoc(doc(db, 'push/owner1/tokens/t1')));
      await assertFails(getDocs(collection(db, 'push/owner1/tokens')));
      await assertFails(setDoc(doc(db, 'push/owner1/tokens/t2'), { token: 'mine' }));
      await assertFails(getDoc(doc(db, 'rateLimits/ip-h-abc-2026-12-01T10')));
      await assertFails(setDoc(doc(db, 'rateLimits/ip-h-abc-2026-12-01T10'), { n: 0 }));
      await assertFails(getDoc(doc(db, 'leadDedupe/deadbeef')));
      await assertFails(setDoc(doc(db, 'leadDedupe/deadbeef'), { leadId: 'x' }));
    }
  });

  await t.test('ANOTHER SIGNED-IN USER sees nothing and writes nothing', async () => {
    for (const p of ['leads/l1', 'conversations/c1', 'conversations/c1/messages/m1', 'content/i1', 'metrics/site1/daily/2026-12-01', 'sites/site1', 'owners/owner2']) {
      await assertFails(getDoc(doc(intruder, p)));
      await assertFails(setDoc(doc(intruder, p), { hacked: true }));
    }
    await assertFails(getDocs(collection(intruder, 'leads')));
    await assertFails(getDocs(query(collection(intruder, 'leads'), where('siteId', '==', 'site1'))));
  });

  await t.test('an anonymous visitor — the one who fills the form — can read and write nothing', async () => {
    await assertFails(getDoc(doc(anon, 'leads/l1')));
    await assertFails(getDocs(collection(anon, 'leads')));
    await assertFails(setDoc(doc(anon, 'leads/mine'), { siteId: 'site1', name: 'bot', status: 'won' }));
    await assertFails(getDoc(doc(anon, 'sites/site1')));
    await assertFails(getDoc(doc(anon, 'metrics/site1/daily/2026-12-01')));
  });

  await t.test('a user who merely CLAIMS to be the owner in a field is not the owner', async () => {
    const liar = env.authenticatedContext('liar', { owner: 'true', admin: true, role: 'owner' }).firestore();
    await assertFails(getDoc(doc(liar, 'leads/l1')));
    await assertFails(getDocs(collection(liar, 'leads')));
  });

  await t.test('collections that are not part of the model are denied outright', async () => {
    for (const db of [ownerClaim, intruder, anon]) {
      await assertFails(getDoc(doc(db, 'somethingElse/x')));
      await assertFails(setDoc(doc(db, 'somethingElse/y'), { a: 1 }));
      await assertFails(getDoc(doc(db, 'leads/l1/private/x')));
    }
  });
});
