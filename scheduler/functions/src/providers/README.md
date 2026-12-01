# Provider adapters

One file per network. Everything a network API says sits in **named constants at the top of the file**,
with a `VERIFY-WITH-DOCS` checklist in the header comment (and the same tables in `SETUP.md` 12–16), because
**none of it was verified** — the build sandbox had no access to the networks' documentation.

## The interface

```js
module.exports = {
  network,        // 'facebook' | 'instagram' | 'youtube' | 'tiktok' | 'telegram'
  label,          // name for the UI
  needsMedia,     // true  -> a target without media is refused when the post is SCHEDULED
  mediaKinds,     // which of 'image' | 'video' this network accepts
  nativeSchedule, // null, or {handoffMs, minLeadMs, maxAheadMs}: the network publishes at a future time
                  // itself, so the runner hands the post over `handoffMs` BEFORE the due time
  secrets,        // defineSecret() handles the publishing function must declare
  validateTarget({ post, account, config }),   // throws an HttpsError with a Hebrew message
  publish({ post, account, token, media, idemKey, http, sleep, now, plannedPublishAt, config }),
                  // -> { externalId, state: 'published' | 'scheduled' | 'processing', note }
                  // throws PublishError(code, hebrewReason, retryable)
  refresh,        // null, or ({ http, refreshToken, now }) -> { accessToken, refreshToken|null, expiresAt }
};
```

Rules an adapter must follow:

- **Never call `fetch` directly.** Use the injected `http` (`src/http.js`), so a test can replace it.
  A test that hits an undeclared route fails instead of reaching a real network.
- **Never read a secret at module load.** Read it inside the function (`credentials()`), so `require` works
  in tests and outside a function.
- **Classify every error.** `retryable: true` only for things that pass on their own (network, timeout,
  429, 5xx, quota). A revoked token, rejected media or a policy refusal must be terminal, otherwise the
  scheduler burns five attempts for nothing.
- **Never return or log a token.** `src/log.js` drops token-shaped fields, but the adapter should not try.
- **An accepted-but-processing post is a success** (`state: 'processing'`), never a retry: re-sending it
  would duplicate the video.
- `media[]` items arrive resolved: `{kind, contentType, size, signedUrl, download()}`. Use `signedUrl` for
  networks that fetch by URL (Facebook, Instagram, Telegram) and `download()` for networks you upload to
  (YouTube, TikTok).

## Adding a network (e.g. LinkedIn, X, Threads)

1. New file with the header block: what the flow is, what is unverified, a numbered VERIFY-WITH-DOCS list.
2. Its OAuth helpers (`authorizeUrl`, `exchangeCode`, `refresh`) if it has them, plus a `flowFor()` branch
   and a case in `handleCallbackCore` in `src/oauth.js`.
3. Register it in `index.js`, add it to `scheduler.config.json` → `networks`, and to `NETWORKS` in
   `src/config.js`.
4. Tests: happy path, each error class, and the scheduling/media rule — then add its table to `SETUP.md`.
