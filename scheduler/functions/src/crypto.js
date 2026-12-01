'use strict';
/**
 * Token encryption at rest.
 *
 * WHY A SECRET MANAGER KEY AND NOT CLOUD KMS (decision, see README "Why Secret Manager and not KMS"):
 *   - the only thing we need is symmetric encryption of a few short strings, done inside the function;
 *   - Secret Manager is already a dependency of this package (every network has client secrets there),
 *     so there is no extra API to enable, no extra IAM role, no extra per-call latency and no per-operation cost;
 *   - a KMS round trip would add a network call to the publish path, which runs on a 5-minute schedule and
 *     must stay fast and failure-tolerant;
 *   - rotation is still possible: TOKEN_ENC_KEY is the key that encrypts, TOKEN_ENC_KEY_OLD (optional) is
 *     still accepted when decrypting, so a rotation is "set the new key, re-encrypt on next refresh, drop the old".
 *   The trade-off, stated honestly: anyone who can read the secret and the Firestore document can read the
 *   tokens. With KMS the key never leaves Google. If that matters later, only this file changes - it is the
 *   single place that turns a plaintext token into a stored record.
 *
 * Format: AES-256-GCM, random 12-byte IV, 16-byte tag.
 *   { v: 1, kid: '<first 8 hex of sha256(key)>', iv: base64, ct: base64, tag: base64, aad: '<uid>:<accountId>:<field>' }
 * The AAD binds a ciphertext to one owner, one account and one field, so a stored token cannot be moved to
 * another account's document and still decrypt.
 */
const crypto = require('node:crypto');

const ALG = 'aes-256-gcm';
const IV_BYTES = 12;
const VERSION = 1;

function parseKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const s = raw.trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) buf = Buffer.from(s, 'hex');
  else {
    try {
      const b = Buffer.from(s, 'base64');
      if (b.length === 32) buf = b;
    } catch (_) {
      /* not base64 */
    }
  }
  if (!buf || buf.length !== 32) return null;
  return { key: buf, kid: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8) };
}

/**
 * @param {() => {primary: string, old?: string}} getKeys  reads the raw secrets (base64 or hex, 32 bytes)
 */
function createCipher(getKeys) {
  function keys() {
    const raw = getKeys() || {};
    const primary = parseKey(raw.primary);
    if (!primary) throw new Error('TOKEN_ENC_KEY missing or not a 32-byte base64/hex key');
    const old = parseKey(raw.old);
    return { primary, all: old && old.kid !== primary.kid ? [primary, old] : [primary] };
  }

  /** @returns {object} the record to store in Firestore (never readable by a client) */
  function encrypt(plaintext, aad) {
    if (typeof plaintext !== 'string' || !plaintext) throw new Error('nothing to encrypt');
    if (typeof aad !== 'string' || !aad) throw new Error('aad required');
    const { primary } = keys();
    const iv = crypto.randomBytes(IV_BYTES);
    const c = crypto.createCipheriv(ALG, primary.key, iv);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return { v: VERSION, kid: primary.kid, iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64'), aad };
  }

  function decrypt(record, aad) {
    if (!record || typeof record !== 'object' || record.v !== VERSION) throw new Error('bad ciphertext record');
    if (typeof aad !== 'string' || !aad || record.aad !== aad) throw new Error('aad mismatch');
    const { all } = keys();
    const candidates = all.filter((k) => !record.kid || k.kid === record.kid);
    if (!candidates.length) throw new Error('no key matches kid ' + String(record.kid).slice(0, 16));
    let lastErr = null;
    for (const k of candidates) {
      try {
        const d = crypto.createDecipheriv(ALG, k.key, Buffer.from(record.iv, 'base64'));
        d.setAAD(Buffer.from(aad, 'utf8'));
        d.setAuthTag(Buffer.from(record.tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(record.ct, 'base64')), d.final()]).toString('utf8');
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error('decryption failed: ' + (lastErr ? lastErr.message : 'unknown'));
  }

  /** true when the record was encrypted with a key that is no longer the primary one (re-encrypt on next refresh). */
  const isStale = (record) => !!record && record.kid !== keys().primary.kid;

  return { encrypt, decrypt, isStale, keyId: () => keys().primary.kid };
}

/** AAD builder: binds a ciphertext to owner + account + field. */
const aadFor = (uid, accountId, field) => `${uid}:${accountId}:${field}`;

module.exports = { createCipher, aadFor, parseKey, ALG, VERSION };
