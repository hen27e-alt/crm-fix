'use strict';
/**
 * Firestore rules tests (need the Firestore emulator + Java).
 * Run:  npm run test:rules
 * Without FIRESTORE_EMULATOR_HOST the whole file is skipped, so `npm test` stays offline-safe.
 *
 * What these prove: the owner can READ their own posts, accounts and logs; the owner can write NOTHING
 * that the server owns (status, results, tokens); another signed-in user can read and write nothing at
 * all; and the token collections are invisible to every client.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const skip = HOST ? false : 'FIRESTORE_EMULATOR_HOST not set - run with `npm run test:rules` (needs Java + firebase-tools)';

test('firestore.rules', { skip }, async (t) => {
  const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
  const { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, orderBy, Timestamp } = require('firebase/firestore');
  const [h, p] = HOST.split(':');
  const env = await initializeTestEnvironment({
    projectId: 'demo-scheduler',
    firestore: { host: h, port: Number(p), rules: fs.readFileSync(path.join(__dirname, '..', '..', '..', 'firestore.rules'), 'utf8') },
  });
  t.after(() => env.cleanup());

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/owner'), { displayName: 'בעלת העסק', email: 'o@x.co', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'users/owner/accounts/facebook-1'), { network: 'facebook', externalId: '1', displayName: 'דף', status: 'active', tokenMeta: { expiresAt: null } });
    await setDoc(doc(db, 'users/owner/accountSecrets/facebook-1'), { access: { v: 1, ct: 'xx' } });
    await setDoc(doc(db, 'users/owner/metaPending/pend1'), { pages: [] });
    await setDoc(doc(db, 'users/owner/posts/p1'), { uid: 'owner', text: 'שלום', status: 'scheduled', runAfter: 1, results: {}, scheduledAt: 2 });
    await setDoc(doc(db, 'users/owner/publishes/p1__facebook-1'), { state: 'sent' });
    await setDoc(doc(db, 'users/owner/logs/l1'), { kind: 'publish', postId: 'p1', at: 1 });
    await setDoc(doc(db, 'users/intruder'), { displayName: 'other', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'oauthStates/st1'), { uid: 'owner', nonce: 'secret' });
  });

  const anon = env.unauthenticatedContext().firestore();
  const owner = env.authenticatedContext('owner').firestore();
  const intruder = env.authenticatedContext('intruder').firestore();

  await t.test('owner reads their own accounts, posts, publishes and logs', async () => {
    await assertSucceeds(getDoc(doc(owner, 'users/owner')));
    await assertSucceeds(getDoc(doc(owner, 'users/owner/accounts/facebook-1')));
    await assertSucceeds(getDocs(collection(owner, 'users/owner/accounts')));
    await assertSucceeds(getDoc(doc(owner, 'users/owner/posts/p1')));
    await assertSucceeds(getDocs(query(collection(owner, 'users/owner/posts'), where('status', '==', 'scheduled'), orderBy('scheduledAt', 'desc'))));
    await assertSucceeds(getDoc(doc(owner, 'users/owner/publishes/p1__facebook-1')));
    await assertSucceeds(getDocs(query(collection(owner, 'users/owner/logs'), orderBy('at', 'desc'))));
  });

  await t.test('NOBODY reads the token collections, the pending Meta connection or the OAuth states', async () => {
    for (const db of [owner, intruder, anon]) {
      await assertFails(getDoc(doc(db, 'users/owner/accountSecrets/facebook-1')));
      await assertFails(getDocs(collection(db, 'users/owner/accountSecrets')));
      await assertFails(getDoc(doc(db, 'users/owner/metaPending/pend1')));
      await assertFails(getDoc(doc(db, 'oauthStates/st1')));
      await assertFails(getDocs(collection(db, 'oauthStates')));
    }
  });

  await t.test('the owner cannot write a post, its status, its results or its errors', async () => {
    await assertFails(setDoc(doc(owner, 'users/owner/posts/p2'), { uid: 'owner', text: 'x', status: 'scheduled' }));
    await assertFails(updateDoc(doc(owner, 'users/owner/posts/p1'), { status: 'done' }));
    await assertFails(updateDoc(doc(owner, 'users/owner/posts/p1'), { results: { 'facebook-1': { status: 'sent' } } }));
    await assertFails(updateDoc(doc(owner, 'users/owner/posts/p1'), { errors: {} }));
    await assertFails(updateDoc(doc(owner, 'users/owner/posts/p1'), { text: 'מעודכן' }));
    await assertFails(deleteDoc(doc(owner, 'users/owner/posts/p1')));
  });

  await t.test('the owner cannot write accounts, token metadata, tokens, publishes or logs', async () => {
    await assertFails(setDoc(doc(owner, 'users/owner/accounts/facebook-2'), { network: 'facebook', status: 'active' }));
    await assertFails(updateDoc(doc(owner, 'users/owner/accounts/facebook-1'), { status: 'active', tokenMeta: { expiresAt: 999 } }));
    await assertFails(setDoc(doc(owner, 'users/owner/accountSecrets/facebook-1'), { access: 'mine' }));
    await assertFails(setDoc(doc(owner, 'users/owner/publishes/p1__facebook-1'), { state: 'pending' }));
    await assertFails(setDoc(doc(owner, 'users/owner/logs/l2'), { kind: 'fake' }));
    await assertFails(deleteDoc(doc(owner, 'users/owner/accounts/facebook-1')));
  });

  await t.test('the profile: the owner may keep displayName/email and nothing else', async () => {
    await assertSucceeds(updateDoc(doc(owner, 'users/owner'), { displayName: 'שם חדש' }));
    await assertFails(updateDoc(doc(owner, 'users/owner'), { createdAt: Timestamp.now() }));
    await assertFails(updateDoc(doc(owner, 'users/owner'), { ownerUid: 'owner', isAdmin: true }));
    await assertFails(deleteDoc(doc(owner, 'users/owner')));
    await assertSucceeds(setDoc(doc(env.authenticatedContext('fresh').firestore(), 'users/fresh'), { displayName: 'חדש', email: 'f@x.co', createdAt: Timestamp.now() }));
    await assertFails(setDoc(doc(env.authenticatedContext('fresh2').firestore(), 'users/fresh2'), { displayName: 'x', createdAt: Timestamp.now(), role: 'admin' }));
  });

  await t.test('ANOTHER SIGNED-IN USER is blocked from every document of the owner', async () => {
    for (const path of ['users/owner', 'users/owner/accounts/facebook-1', 'users/owner/posts/p1', 'users/owner/logs/l1', 'users/owner/publishes/p1__facebook-1']) {
      await assertFails(getDoc(doc(intruder, path)));
      await assertFails(setDoc(doc(intruder, path), { hacked: true }));
    }
    await assertFails(getDocs(collection(intruder, 'users/owner/posts')));
  });

  await t.test('an anonymous visitor is blocked everywhere', async () => {
    await assertFails(getDoc(doc(anon, 'users/owner/posts/p1')));
    await assertFails(getDoc(doc(anon, 'users/owner')));
    await assertFails(setDoc(doc(anon, 'users/anon/posts/x'), { text: 'x' }));
  });

  await t.test('collections that are not part of the model are denied outright', async () => {
    for (const db of [owner, intruder, anon]) {
      await assertFails(getDoc(doc(db, 'anything/else')));
      await assertFails(setDoc(doc(db, 'anything/else'), { a: 1 }));
    }
  });
});
