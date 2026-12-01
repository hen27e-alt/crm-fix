# Scheduler — real social media scheduling for the CRM

Server-side scheduling and publishing to **Facebook Pages, Instagram, YouTube, TikTok and Telegram**
for the owner's CRM (`/index.html`). Hebrew / RTL. One Firebase project, one owner.

Today the CRM only publishes while the page is open, and only Telegram goes out automatically
(`sendTelegram` in `index.html`); everything else opens a share window. This package replaces that with a
Cloud Function that runs **every 5 minutes** whether the CRM is open or not.

- Owner setup guide (Hebrew, step by step): [`SETUP.md`](SETUP.md)
- Adapter interface: [`functions/src/providers/README.md`](functions/src/providers/README.md)
- **Nothing about the networks' APIs was verified** — see "Honesty" below.

## Structure

```
scheduler/
  README.md  SETUP.md
  scheduler.config.json     ONE config (region, limits, owner uid, per-network defaults)
  firebase.json             functions (nodejs22) + firestore + storage rules (+ emulators)
  .firebaserc.example       copy to .firebaserc and set the project id
  firestore.rules           default deny; owner-only reads; NO client writes to posts/accounts/logs
  firestore.indexes.json    posts(status, runAfter) collection group; posts(status, scheduledAt); logs(postId, at)
  storage.rules             owner writes only users/{uid}/media/**, MIME + size limits, no client reads
  scripts/sync-config.js    copies the config into functions/ before deploy (predeploy hook)
  functions/
    index.js                startConnect, oauthCallback, listMetaPages, connectMetaPage, connectTelegram,
                            disconnectAccount, createScheduledPost, cancelScheduledPost,
                            runDuePosts (every 5 minutes), runDueNow
    src/config.js           config loader + validation
    src/errors.js           Hebrew messages (MSG for callables, PUB for per-target reasons), PublishError
    src/log.js              structured logging that drops anything token/secret/PII shaped
    src/util.js             PURE helpers (text cleaning, ids, constant-time compare, idempotency key)
    src/crypto.js           AES-256-GCM token encryption, AAD-bound, key rotation
    src/http.js             the ONE fetch wrapper; injected into every adapter (tests replace it)
    src/accounts.js         account metadata + encrypted tokens + refresh-on-demand
    src/media.js            Storage metadata checks, signed URLs, downloads
    src/posts.js            create / cancel, per-target due-time planning
    src/runner.js           THE scheduler: due selection, claim-then-send, retries, per-target results
    src/oauth.js            one-time states, Meta page picking, YouTube/TikTok connect, Telegram token
    src/providers/          facebook, instagram, youtube, tiktok, telegram, meta (shared), index (registry)
    src/lib.js              reusable exports for another functions package
    test/                   node:test unit tests + fakes; test/rules/* need the emulator
  web/scheduler.js          the ES module the CRM imports (sign-in, connect, upload, create, live status)
```

## Data model

| path | who writes | who reads |
|---|---|---|
| `users/{uid}` | owner (displayName, email only) | owner |
| `users/{uid}/accounts/{accountId}` | functions only | owner — **metadata only**: network, displayName, externalId, status, scopes, `tokenMeta` (expiry / refreshedAt / hasRefreshToken / keyId) |
| `users/{uid}/accountSecrets/{accountId}` | functions only | **nobody** — the AES-256-GCM records |
| `users/{uid}/metaPending/{id}` | functions only | **nobody** — a Meta connection waiting for a page choice (holds page tokens, deleted the moment it is used) |
| `users/{uid}/posts/{postId}` | functions only | owner — text, title, media, targets, scheduledAt, runAfter, status, `results{accountId}`, `errors{accountId}`, pending |
| `users/{uid}/publishes/{postId__accountId}` | functions only | owner — the idempotency reservation |
| `users/{uid}/logs/{id}` | functions only | owner — one row per publish attempt |
| `oauthStates/{id}` | functions only | **nobody** |

`accountId` is deterministic (`facebook-<pageId>`, `instagram-<igId>`, `youtube-<channelId>`,
`tiktok-<openId>`, `telegram-<chatId>`), so re-connecting updates one document instead of piling up.

## How a scheduled post works

1. `createScheduledPost` validates everything **at scheduling time**: text length per network, media
   (metadata read from Storage, never trusted from the client), the account exists and is active, and the
   per-network media rule — an **Instagram target with no image or video is refused here**, with a Hebrew
   message, not hours later.
2. Each target gets its own `dueAt`. Networks that can schedule by themselves (Facebook
   `scheduled_publish_time`, YouTube `status.publishAt`) are handed the post **early** (30 / 45 minutes
   before the due time), so a late scheduler run cannot make the post late. The rest publish at the due time.
3. `runDuePosts` runs every 5 minutes: it picks due posts (collection group query), **claims** each one in a
   transaction (status `publishing` + random `claimToken` + lease), publishes every target that is due,
   and writes the results back **only if it still holds the claim**.
4. A retryable failure (network, 429, 5xx, YouTube quota) is retried at 1m / 5m / 15m / 1h / 3h up to
   `maxAttemptsPerTarget`, then becomes terminal with `PUB.retriesExhausted`. A terminal failure (revoked
   token, rejected media, policy) fails immediately. A post more than 6 hours late is never published.
5. The post ends as `done`, `partial` (some targets published) or `failed`.

### Why double-posting cannot happen in the normal case

1. **Claim-then-send** on the post document (one transaction, lease + claim token).
2. **A reservation per (post, account)**: `users/{uid}/publishes/{postId__accountId}`. `sent` means never
   again, whatever the post document says; a live `sending` means another run is inside the network call.
3. **Per-target state**, so a partial failure retries only what failed.

The one case that is *not* closed: the function is killed **inside** the network call after the network
accepted the post. None of these five APIs offers an idempotency key, so a stale reservation is allowed one
more attempt and the document records `retriedAfterStale` — visible, counted and tested.

## Why Secret Manager and not Cloud KMS

Tokens are encrypted with AES-256-GCM in `src/crypto.js`, using a 32-byte key stored as the
`TOKEN_ENC_KEY` secret (and `TOKEN_ENC_KEY_OLD` while rotating).

- Secret Manager is **already** a dependency here (every network has client secrets in it), so there is no
  extra API to enable, no extra IAM role, no extra call on the publish path and no per-operation cost.
- The publishing function runs on a schedule with a lease; adding a KMS round trip per token to it buys
  nothing operationally.
- Rotation still works: a ciphertext carries the key id (`kid`), the old key is accepted while decrypting,
  and every token touched is re-encrypted with the current key.
- **The trade-off, stated plainly:** whoever can read the secret *and* the Firestore document can read the
  tokens; with KMS the key never leaves Google. If that becomes the requirement, `src/crypto.js` is the only
  file that changes — it is the single place where a plaintext token becomes a stored record.

Each ciphertext is bound by AAD to `uid:accountId:field`, so a stored token cannot be moved to another
account's document (or another owner's) and still decrypt.

## What works without each platform's review

| network | without review | after review |
|---|---|---|
| **Facebook Page** | full publishing to a page you administer, including Facebook-side scheduling | pages you do not own / a public app |
| **Instagram** | publishing to a Business/Creator account linked to your page. **Media is mandatory** | other people's accounts |
| **YouTube** | **private videos only**; `publishAt` and `public` are ignored; ~6 uploads/day (1,600 quota units each of 10,000); refresh token expires after 7 days; every account must be a Test User | public videos, real scheduling, more quota |
| **TikTok** | **`SELF_ONLY` only** (visible to the owner) | `PUBLIC_TO_EVERYONE` |
| **Telegram** | everything, immediately | — |

## Honesty: what was verified

**Nothing about the five networks' APIs.** The build sandbox could not resolve `developers.facebook.com`
or `developers.google.com` (DNS blocked), and no app, page, channel or TikTok account was available.
Every endpoint, parameter, scope, status value and error code is the author's recollection of the public
APIs, isolated in a named constant at the top of its adapter and listed in the VERIFY-WITH-DOCS tables in
`SETUP.md` sections 12–16. The tests prove the code behaves as those constants say, against a mocked
`fetch`; they do **not** prove the APIs behave that way. **Go through sections 12–16 before publishing
anything real.**

## Testing

```bash
cd functions && npm install
npm test            # 83 tests, offline: fake Firestore, fake Storage, mocked fetch. No network call ever
npm run test:rules  # 14 tests, needs Java + firebase-tools: Firestore AND Storage rules on the emulator
npm run test:all
```

Covered: encryption round-trip / AAD binding / tamper / rotation; media validation and signed URLs;
token refresh, rotating refresh tokens, revoked-token handling; post validation including the Instagram
text-only rejection; due-post selection; **claim-then-send under two concurrent runs (no double post)**;
reservation-only protection; stale reservations; retry and backoff; the retry cap; terminal vs retryable
errors; per-target partial failure; missed windows; cancel; every adapter's happy path and error mapping;
the OAuth state being single-use; and the rules (owner-only reads, no client writes, tokens invisible).

The emulator does not enforce composite indexes: after deploying, exercise the real due-post query once.

## The CRM changes this needs (`index.html` — owned by another engineer, NOT edited here)

1. **Load the module** once, near the other scripts:
   `const S = createScheduler({ firebaseConfig, region: 'europe-west1' })` from
   `./scheduler/web/scheduler.js`, then `await S.ready()`.
2. **`PLATS` (~line 667)**: `mode` becomes `'שליחה אוטומטית'` for facebook / instagram / youtube / tiktok /
   telegram; drop `whatsapp` from the automatic list (it has no publishing API — keep it as a share link).
   The per-platform `fields` (telegram token / chat) are no longer typed into the browser: replace that modal
   with `S.connect(network)` buttons for the four OAuth networks and one `S.connectTelegram(token, chatId)`
   form. Instagram and YouTube/TikTok chips should be disabled unless media (image/video, video) is attached —
   `S.checkTargets({accountIds, accounts, media})` returns exactly the Hebrew problems to show.
3. **`S.conns` / `savePlatform` / `disconnectPlat`**: the connection state now comes from
   `S.onAccounts(list => ...)` (live from Firestore) instead of `localStorage`. **Delete the stored
   Telegram bot token from `crm_pro_v3` on first run** — it must not stay in the browser.
4. **`shareUrl` (~996) and `openShare`**: keep them only as a manual fallback (and for WhatsApp); nothing
   in the normal flow needs the "copy the text and paste it" step any more.
5. **`sendTelegram` (~1009) and `dispatchPost` (~1019): delete.** `publishPost` / `submitPost` call
   `await S.createPost({ text, title, media, accountIds, scheduledAt })` and show the Hebrew error it
   throws (that is where an Instagram-without-media is refused). The platform checkboxes become account
   ids, since one network can have several accounts.
6. **`tickScheduled` and the 30-second timer: delete.** Scheduling is the server's job; the CRM no longer
   needs to be open, and there is no "missed" state to invent in the browser. `S.onPosts(...)` streams the
   live list; `post.statusLabel`, `post.targets[].statusLabel` and `post.errorText` are ready for
   `postsTableHTML` / `postRow`, so `statusLbl` / `statusCls` only need the new values
   (`publishing`, `partial`, `cancelled`).
7. **Media**: add a file input to the post modal → `S.uploadMedia(file, {onProgress})` → pass the returned
   `{path}` to `createPost`. Also add a cancel button for a scheduled post (`S.cancelPost(postId)`) and,
   optionally, "publish now" (`S.runNow()`).
8. **After an OAuth redirect** the CRM is reloaded with `?connect=...`: call `S.readConnectResult()` on
   load; when it returns `next: 'choose-page'`, show `S.listMetaPages(pendingId)` and finish with
   `S.connectMetaPage(pendingId, pageId, withInstagram)`.
9. **CSP** (`tools/gen-csp.py`, `vercel.json`, `firebase.json`): allow `https://www.gstatic.com`
   (the Firebase SDK), `https://*.googleapis.com`, `https://*.cloudfunctions.net`,
   `https://firebasestorage.googleapis.com` and `https://securetoken.googleapis.com`;
   `https://api.telegram.org` is no longer needed in the browser.

## Known limitations / follow-ups

- **Every network API detail is unverified** (see Honesty, and `SETUP.md` 12–16).
- YouTube and TikTok videos are buffered in memory on the way out, so `runDuePosts` asks for 1 GiB and the
  video limit is 200 MB. Streaming (or chunked TikTok uploads) is the fix if bigger files are needed.
- One media file per post: no Instagram carousels, no Facebook albums, no TikTok photo posts.
- Instagram container polling happens inside the run (up to ~1 minute); a very long video processing time
  turns into a retry on the next run rather than a wait.
- `oauthStates` and `metaPending` documents are not garbage-collected (they expire logically; a scheduled
  cleanup would be a few lines).
- No per-network analytics/read-back after publishing (reach, comments), and no editing of an already
  handed-over Facebook/YouTube scheduled post — only cancel, which cannot take back what the network already has.
- Telegram sends media by URL, so a signed URL must still be valid when Telegram fetches it
  (`signedUrlMinutes`, default 120).
- The CRM's WhatsApp "platform" has no publishing API and stays a share link.
