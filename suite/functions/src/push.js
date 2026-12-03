'use strict';
/**
 * FCM registration and sending. Tokens live ONLY on the server, under push/{uid}/tokens/{tokenId},
 * which no client can read or write (firestore.rules). The token id is a hash of the token, so the
 * same device registering twice updates one document instead of piling up.
 *
 * `messaging` is injected, so no test ever reaches Google. The shape used here:
 *   messaging.sendEachForMulticast({ tokens[], notification, data, webpush })
 *     -> { responses: [ { success: bool, error?: { code: string } } ] }   (firebase-admin 13)
 *
 * A notification deliberately carries NO personal detail: a lock screen is a public screen, so the
 * text is "פנייה חדשה מהאתר" and the name/phone are only visible after the owner opens the panel.
 */
const { MSG, httpsError } = require('./errors');
const { keyedHash, cleanLine, toMillis } = require('./util');

/** FCM web tokens are long opaque strings. This is a shape check, not a validity check. */
const TOKEN_RE = /^[A-Za-z0-9_:.~%-]{64,4096}$/;
const PLATFORMS = Object.freeze(['web', 'ios-pwa', 'android']);
/** Codes that mean "this token is gone for good" -> delete it. */
const DEAD_CODES = Object.freeze([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
  'registration-token-not-registered',
]);

const tokenId = (token, salt) => keyedHash(salt || 'suite', 'fcm', token);

function registerInput(data) {
  const d = data && typeof data === 'object' ? data : {};
  const token = typeof d.token === 'string' ? d.token.trim() : '';
  if (!TOKEN_RE.test(token)) throw httpsError('invalid-argument', MSG.badToken);
  const platform = PLATFORMS.includes(d.platform) ? d.platform : 'web';
  // Free text from the browser, capped and cleaned; never a user agent string in full.
  const label = cleanLine(d.label, 40);
  const topics = {
    newLead: d.newLead !== false,
    newMessage: d.newMessage !== false,
  };
  return { token, platform, label, topics };
}

/** Idempotent: re-registering the same token refreshes lastSeenAt and the topic choices. */
async function registerPushCore({ db, uid, data, nowMs = Date.now(), config, hashSalt = 'suite' }) {
  const { token, platform, label, topics } = registerInput(data);
  const id = tokenId(token, hashSalt);
  const col = db.collection('push').doc(uid).collection('tokens');
  const existing = await col.get();
  const others = existing.docs.filter((s) => s.id !== id);
  if (others.length >= config.push.maxTokensPerUser) {
    // Make room by dropping the least recently seen device, rather than refusing the new one.
    const oldest = others.slice().sort((a, b) => (toMillis(a.data().lastSeenAt) || 0) - (toMillis(b.data().lastSeenAt) || 0))[0];
    if (oldest) await col.doc(oldest.id).delete();
  }
  const prev = existing.docs.find((s) => s.id === id);
  await col.doc(id).set(
    {
      token,
      platform,
      label,
      topics,
      createdAt: prev ? prev.data().createdAt || new Date(nowMs) : new Date(nowMs),
      lastSeenAt: new Date(nowMs),
      failures: 0,
    },
    { merge: true }
  );
  return { tokenId: id, platform, topics, registered: true };
}

async function unregisterPushCore({ db, uid, data, hashSalt = 'suite' }) {
  const d = data && typeof data === 'object' ? data : {};
  let id = typeof d.tokenId === 'string' && /^[a-f0-9]{8,64}$/.test(d.tokenId) ? d.tokenId : '';
  if (!id) {
    const token = typeof d.token === 'string' ? d.token.trim() : '';
    if (!TOKEN_RE.test(token)) throw httpsError('invalid-argument', MSG.badToken);
    id = tokenId(token, hashSalt);
  }
  await db.collection('push').doc(uid).collection('tokens').doc(id).delete();
  return { tokenId: id, removed: true };
}

/** Hebrew copy for the two events the contract asks for. No names, no phone numbers, no text. */
function buildNotification(kind, { source = '', siteId = '', count = 1 } = {}) {
  const SRC = { form: 'מהטופס באתר', chat: 'מהצ׳אט', fb_lead: 'מפייסבוק', whatsapp: 'מוואטסאפ', telegram: 'מטלגרם', messenger: 'ממסנג׳ר' };
  if (kind === 'newMessage') {
    return {
      title: 'הודעה חדשה',
      body: count > 1 ? `${count} הודעות חדשות ממתינות לתשובה` : 'הגיעה הודעה חדשה. פתחו את הלוח כדי לקרוא ולהשיב.',
      topic: 'newMessage',
      path: '/panel/?view=inbox',
    };
  }
  return {
    title: 'פנייה חדשה',
    body: `התקבלה פנייה חדשה ${SRC[source] || ''}`.trim() + '. פתחו את הלוח כדי לראות את הפרטים.',
    topic: 'newLead',
    path: '/panel/?view=inbox',
  };
}

/**
 * Sends one notification to every live device of `uid`, then CLEANS UP: a token FCM calls dead is
 * deleted on the spot, a token that failed temporarily gets a counter, and a token nobody has used
 * for `tokenStaleDays` is dropped too (a browser that stopped refreshing it will never receive again).
 *
 * @returns {{ sent:number, failed:number, removed:number, skipped:number }}
 */
async function notify({ db, messaging, uid, kind, payload = {}, nowMs = Date.now(), config, log = null }) {
  const note = buildNotification(kind, payload);
  const col = db.collection('push').doc(uid).collection('tokens');
  const snap = await col.get();
  const staleBefore = nowMs - config.push.tokenStaleDays * 86400e3;
  const live = [];
  let removed = 0;
  let skipped = 0;
  for (const s of snap.docs) {
    const d = s.data();
    const seen = toMillis(d.lastSeenAt) || toMillis(d.createdAt) || 0;
    if (seen && seen < staleBefore) {
      await col.doc(s.id).delete();
      removed++;
      continue;
    }
    if (d.topics && d.topics[note.topic] === false) {
      skipped++;
      continue;
    }
    if (typeof d.token === 'string' && d.token) live.push({ id: s.id, token: d.token });
  }
  if (!live.length) {
    if (log) log.info('push: nothing to send', { kind: String(kind), removed, skipped });
    return { sent: 0, failed: 0, removed, skipped };
  }
  const res = await messaging.sendEachForMulticast({
    tokens: live.map((t) => t.token),
    notification: { title: note.title, body: note.body },
    data: { kind: String(kind), path: note.path, siteId: String(payload.siteId || ''), leadId: String(payload.leadId || '') },
    webpush: { fcmOptions: { link: note.path }, notification: { tag: String(kind), icon: '/pwa/icons/icon-192.png' } },
  });
  const responses = (res && res.responses) || [];
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < live.length; i++) {
    const r = responses[i] || { success: false, error: { code: 'unknown' } };
    if (r.success) {
      sent++;
      continue;
    }
    failed++;
    const code = (r.error && r.error.code) || '';
    if (DEAD_CODES.includes(code)) {
      await col.doc(live[i].id).delete();
      removed++;
    } else {
      const cur = snap.docs.find((s) => s.id === live[i].id);
      const fails = (cur && Number(cur.data().failures)) || 0;
      // Five consecutive failures: treat the token as gone rather than retry it forever.
      if (fails + 1 >= 5) {
        await col.doc(live[i].id).delete();
        removed++;
      } else {
        await col.doc(live[i].id).set({ failures: fails + 1, lastErrorCode: String(code).slice(0, 60) }, { merge: true });
      }
    }
  }
  if (log) log.info('push sent', { kind: String(kind), sent, failed, removed, skipped });
  return { sent, failed, removed, skipped };
}

module.exports = { TOKEN_RE, PLATFORMS, DEAD_CODES, tokenId, registerInput, registerPushCore, unregisterPushCore, buildNotification, notify };
