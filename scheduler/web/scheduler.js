/**
 * scheduler.js - the browser side of the social media scheduler.
 *
 * One ES module the CRM imports. It does sign-in, connecting accounts, uploading media, creating and
 * cancelling scheduled posts, and live status - and it NEVER holds a social-network token: everything
 * that needs a token happens in Cloud Functions.
 *
 *   import { createScheduler } from './scheduler/web/scheduler.js';
 *   const S = createScheduler({ firebaseConfig: {...}, region: 'europe-west1' });
 *   await S.ready();
 *   S.onAuth(user => ...);            await S.signIn();      // Google
 *   S.onAccounts(list => ...);        await S.connect('facebook');
 *   S.onPosts(list => ...);           await S.createPost({ text, accountIds, scheduledAt });
 *
 * The Firebase SDK is loaded from Google's CDN at the version below; pass `sdkBase` to self-host it.
 * Nothing here writes to Firestore: the rules forbid it, which is what keeps a post's status honest.
 */
const SDK_VERSION = '12.19.0';
const DEFAULT_SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;

/** Networks that can be connected with an OAuth redirect (Telegram is a pasted bot token instead). */
export const OAUTH_NETWORKS = ['facebook', 'instagram', 'youtube', 'tiktok'];
export const NETWORK_LABELS = { facebook: 'Facebook Page', instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', telegram: 'Telegram' };
/** What the server will refuse at scheduling time, so the UI can grey it out first. */
export const NETWORK_MEDIA = { facebook: 'optional', instagram: 'image-or-video', youtube: 'video', tiktok: 'video', telegram: 'optional' };
export const ALLOWED_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'];
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

const STATUS_HE = {
  scheduled: 'מתוזמן',
  publishing: 'מפרסם',
  done: 'פורסם',
  partial: 'פורסם חלקית',
  failed: 'נכשל',
  cancelled: 'בוטל',
};
const TARGET_STATUS_HE = { pending: 'ממתין', retry: 'ינוסה שוב', sent: 'נשלח', processing: 'בעיבוד', failed: 'נכשל', cancelled: 'בוטל' };
export const statusLabel = (s) => STATUS_HE[s] || s;
export const targetStatusLabel = (s) => TARGET_STATUS_HE[s] || s;

export function createScheduler({ firebaseConfig, region = 'europe-west1', sdkBase = DEFAULT_SDK_BASE } = {}) {
  if (!firebaseConfig || !firebaseConfig.projectId) throw new Error('createScheduler: firebaseConfig חסר');

  let mods = null;
  let app = null;
  let auth = null;
  let db = null;
  let fns = null;
  let storage = null;
  let user = null;
  const listeners = { auth: new Set(), accounts: new Set(), posts: new Set() };
  let unsubAccounts = null;
  let unsubPosts = null;

  /** Loads the Firebase SDK once. */
  async function ready() {
    if (mods) return mods;
    const [appM, authM, fsM, fnM, stM] = await Promise.all([
      import(`${sdkBase}/firebase-app.js`),
      import(`${sdkBase}/firebase-auth.js`),
      import(`${sdkBase}/firebase-firestore.js`),
      import(`${sdkBase}/firebase-functions.js`),
      import(`${sdkBase}/firebase-storage.js`),
    ]);
    mods = { appM, authM, fsM, fnM, stM };
    app = appM.initializeApp(firebaseConfig);
    auth = authM.getAuth(app);
    db = fsM.getFirestore(app);
    fns = fnM.getFunctions(app, region);
    storage = stM.getStorage(app);
    authM.onAuthStateChanged(auth, (u) => {
      user = u;
      emit('auth', u);
      watch(u);
    });
    return mods;
  }

  const emit = (kind, value) => listeners[kind].forEach((fn) => {
    try {
      fn(value);
    } catch (e) {
      console.error('scheduler listener failed', e);
    }
  });

  const call = async (name, data) => {
    await ready();
    try {
      const res = await mods.fnM.httpsCallable(fns, name)(data || {});
      return res.data;
    } catch (e) {
      // Cloud Functions errors arrive with a Hebrew `message` straight from the server.
      throw Object.assign(new Error(e && e.message ? e.message : 'אירעה שגיאה. נסו שוב מאוחר יותר.'), { code: e && e.code, details: e && e.details });
    }
  };

  /** Live account and post lists for the signed-in owner (read-only: every write is a callable). */
  function watch(u) {
    if (unsubAccounts) (unsubAccounts(), (unsubAccounts = null));
    if (unsubPosts) (unsubPosts(), (unsubPosts = null));
    if (!u) {
      emit('accounts', []);
      emit('posts', []);
      return;
    }
    const { collection, query, where, orderBy, limit, onSnapshot } = mods.fsM;
    unsubAccounts = onSnapshot(query(collection(db, `users/${u.uid}/accounts`), where('status', '==', 'active')), (snap) =>
      emit('accounts', snap.docs.map((d) => ({ accountId: d.id, ...d.data(), label: NETWORK_LABELS[d.data().network] || d.data().network })))
    );
    unsubPosts = onSnapshot(query(collection(db, `users/${u.uid}/posts`), orderBy('createdAt', 'desc'), limit(100)), (snap) =>
      emit('posts', snap.docs.map((d) => decoratePost(d.id, d.data())))
    );
  }

  /** Adds the Hebrew labels and a single "what happened" line the CRM can show in its table. */
  function decoratePost(postId, p) {
    const results = p.results || {};
    const targets = (p.targets || []).map((t) => ({
      ...t,
      label: NETWORK_LABELS[t.network] || t.network,
      status: (results[t.accountId] || {}).status || 'pending',
      statusLabel: targetStatusLabel((results[t.accountId] || {}).status || 'pending'),
      error: (results[t.accountId] || {}).error || '',
      externalId: (results[t.accountId] || {}).externalId || '',
      note: (results[t.accountId] || {}).note || '',
      attempts: (results[t.accountId] || {}).attempts || 0,
      nextAttemptAt: (results[t.accountId] || {}).nextAttemptAt || null,
    }));
    const errors = Object.values(p.errors || {});
    return {
      postId,
      text: p.text || '',
      title: p.title || '',
      media: p.media || [],
      scheduledAt: p.scheduledAt || null,
      status: p.status,
      statusLabel: statusLabel(p.status),
      pending: p.pending || 0,
      targets,
      errorText: errors.join(' · '),
      canCancel: p.status === 'scheduled',
    };
  }

  // ---------------------------------------------------------------- auth
  async function signIn() {
    await ready();
    const { GoogleAuthProvider, signInWithPopup } = mods.authM;
    const cred = await signInWithPopup(auth, new GoogleAuthProvider());
    return cred.user;
  }
  const signOut = async () => {
    await ready();
    return mods.authM.signOut(auth);
  };
  const currentUser = () => user;

  // ---------------------------------------------------------------- accounts
  /**
   * Starts an OAuth connect. Returns the URL; by default the browser is sent there.
   * After the network redirects back, the CRM page is reloaded with ?connect=ok&next=choose-page&pendingId=...
   * for Meta - then call listMetaPages(pendingId) and connectMetaPage(...).
   */
  async function connect(network, { redirect = true } = {}) {
    if (!OAUTH_NETWORKS.includes(network)) throw new Error('הרשת הזו אינה מתחברת כך');
    const { url } = await call('startConnect', { network });
    if (redirect) location.assign(url);
    return url;
  }
  const listMetaPages = (pendingId) => call('listMetaPages', { pendingId });
  const connectMetaPage = (pendingId, pageId, withInstagram = true) => call('connectMetaPage', { pendingId, pageId, withInstagram });
  const connectTelegram = (botToken, chatId) => call('connectTelegram', { botToken, chatId });
  const disconnect = (accountId) => call('disconnectAccount', { accountId });

  /** Reads ?connect=... out of the URL after an OAuth redirect (and cleans it off). */
  function readConnectResult(search = location.search) {
    const q = new URLSearchParams(search);
    if (!q.get('connect')) return null;
    const out = { ok: q.get('connect') === 'ok', network: q.get('network') || '', next: q.get('next') || '', pendingId: q.get('pendingId') || '', accountId: q.get('accountId') || '' };
    try {
      history.replaceState(null, '', location.pathname);
    } catch (_) {
      /* a sandboxed iframe may refuse */
    }
    return out;
  }

  // ---------------------------------------------------------------- media
  /** Uploads one file to users/{uid}/media/... and returns the ref a post needs. */
  async function uploadMedia(file, { onProgress } = {}) {
    await ready();
    if (!user) throw new Error('יש להתחבר כדי להעלות קובץ');
    if (!file || !ALLOWED_MEDIA_TYPES.includes(file.type)) throw new Error('סוג הקובץ אינו נתמך. תמונה: JPG/PNG/WEBP, וידאו: MP4/MOV/WEBM');
    const isVideo = file.type.startsWith('video/');
    if (file.size > (isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw new Error(isVideo ? 'הסרטון גדול מ-200MB' : 'התמונה גדולה מ-8MB');
    const { ref, uploadBytesResumable } = mods.stM;
    const ext = (file.name.match(/\.[A-Za-z0-9]{1,5}$/) || [''])[0].toLowerCase();
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${ext}`;
    const path = `users/${user.uid}/media/${id}`;
    const task = uploadBytesResumable(ref(storage, path), file, { contentType: file.type });
    await new Promise((resolve, reject) => {
      task.on(
        'state_changed',
        (s) => onProgress && onProgress(s.totalBytes ? s.bytesTransferred / s.totalBytes : 0),
        reject,
        resolve
      );
    });
    return { path, contentType: file.type, size: file.size, kind: isVideo ? 'video' : 'image' };
  }

  // ---------------------------------------------------------------- posts
  /**
   * @param {{text?:string, title?:string, media?:Array<{path:string}>, accountIds:string[], scheduledAt?:number|string|Date}} p
   * Throws with a Hebrew message - e.g. an Instagram target with no media is refused HERE, before the post exists.
   */
  function createPost({ text = '', title = '', media = [], accountIds = [], scheduledAt = null }) {
    const at = scheduledAt instanceof Date ? scheduledAt.getTime() : scheduledAt;
    return call('createScheduledPost', { text, title, media: media.map((m) => ({ path: m.path })), accountIds, scheduledAt: at });
  }
  const cancelPost = (postId) => call('cancelScheduledPost', { postId });
  /** Runs a scheduler pass now instead of waiting up to 5 minutes (manual "send now" / retry). */
  const runNow = () => call('runDueNow', {});

  /** What the UI should refuse before it calls the server. */
  function checkTargets({ accountIds = [], accounts = [], media = [] }) {
    const problems = [];
    const byId = new Map(accounts.map((a) => [a.accountId, a]));
    const hasVideo = media.some((m) => (m.kind || m.contentType || '').includes('video'));
    for (const id of accountIds) {
      const a = byId.get(id);
      if (!a) {
        problems.push('חשבון שנבחר אינו מחובר');
        continue;
      }
      const need = NETWORK_MEDIA[a.network];
      if (need === 'image-or-video' && !media.length) problems.push(`${NETWORK_LABELS[a.network]} מחייב תמונה או סרטון`);
      if (need === 'video' && !hasVideo) problems.push(`${NETWORK_LABELS[a.network]} מחייב סרטון`);
    }
    return problems;
  }

  const onAuth = (fn) => (listeners.auth.add(fn), user !== null && fn(user), () => listeners.auth.delete(fn));
  const onAccounts = (fn) => (listeners.accounts.add(fn), () => listeners.accounts.delete(fn));
  const onPosts = (fn) => (listeners.posts.add(fn), () => listeners.posts.delete(fn));

  return {
    ready,
    signIn,
    signOut,
    currentUser,
    onAuth,
    onAccounts,
    onPosts,
    connect,
    readConnectResult,
    listMetaPages,
    connectMetaPage,
    connectTelegram,
    disconnect,
    uploadMedia,
    createPost,
    cancelPost,
    runNow,
    checkTargets,
    statusLabel,
    targetStatusLabel,
  };
}

export default createScheduler;
