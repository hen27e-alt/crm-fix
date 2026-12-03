'use strict';
/** Fakes for the content studio tests: Storage metadata and the scheduler package's entry point. */

/** `fileStore` as `content.js` expects it: metadata(path) -> {size, contentType, metadata{width,height}} | null */
function fakeFileStore(files = {}) {
  const store = new Map(Object.entries(files));
  return {
    calls: [],
    store,
    async metadata(path) {
      this.calls.push(path);
      return store.has(path) ? { ...store.get(path) } : null;
    },
    async signedUrl(path, expiresAtMs) {
      if (!store.has(path)) throw new Error('missing');
      return `https://signed.example/${encodeURIComponent(path)}?exp=${expiresAtMs}`;
    },
    put(path, meta) {
      store.set(path, meta);
    },
    remove(path) {
      store.delete(path);
    },
  };
}

const image = (over = {}) => ({ contentType: 'image/jpeg', size: 200000, metadata: { width: 1080, height: 1080 }, ...over });
const video = (over = {}) => ({ contentType: 'video/mp4', size: 5000000, metadata: { width: 1080, height: 1920 }, ...over });

/**
 * Stands in for the scheduler package (`scheduler/functions` -> createScheduledPost).
 * Records every hand-off so a test can assert the per-network variant text that went out.
 */
function fakeScheduler({ failOn = null, failAll = false } = {}) {
  let n = 0;
  return {
    calls: [],
    async createScheduledPost({ uid, data }) {
      this.calls.push({ uid, data });
      const net = (data.accountIds[0] || '').split('-')[0];
      if (failAll || (failOn && net === failOn)) throw new Error('המתזמן דחה את הפרסום');
      n += 1;
      return { postId: `post${n}`, status: 'scheduled', scheduledAt: data.scheduledAt };
    },
  };
}

/** Accounts as the scheduler stores them: users/{uid}/accounts/{accountId} */
function seedAccounts(db, uid, list) {
  for (const a of list) {
    const id = a.accountId || `${a.network}-1`;
    db.seed(`users/${uid}/accounts/${id}`, {
      accountId: id,
      network: a.network,
      displayName: a.displayName || a.network,
      externalId: a.externalId || '123',
      status: a.status || 'active',
    });
  }
}

module.exports = { fakeFileStore, fakeScheduler, seedAccounts, image, video };
