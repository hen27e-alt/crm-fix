/**
 * panel.js — the owner panel of the marketing suite.
 *
 * One ES module a site imports. Hebrew, RTL, mobile-first (390px) and comfortable on a desktop.
 * It shows: a leads inbox (filter, status, note, click-to-call, click-to-mail, copy), a dashboard
 * built ONLY from real numbers, and a settings view (push notifications, install, embed snippets).
 *
 *   import { createPanel } from './suite/web/panel/panel.js';
 *   const P = createPanel({
 *     mount: document.querySelector('#panel'),
 *     firebaseConfig: { apiKey: '…', authDomain: '…', projectId: '…', appId: '…', messagingSenderId: '…' },
 *     region: 'europe-west1',
 *     siteId: 'main',
 *     siteName: 'האתר שלי',
 *     vapidKey: 'B…',            // Firebase Console → Cloud Messaging → Web Push certificates
 *     swPath: '/firebase-messaging-sw.js',
 *   });
 *   await P.start();
 *
 * It NEVER writes to Firestore: leads, metrics and push tokens all move through callables, which is
 * what keeps a status and a metric honest (firestore.rules forbids every client write).
 * Nothing is rendered to anyone who is not the owner.
 */
import { PANEL_CSS } from './panel.css.js';

const SDK_VERSION = '12.19.0';
const DEFAULT_SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;

export const STATUS_HE = Object.freeze({ new: 'חדש', open: 'בטיפול', won: 'נסגר בהצלחה', lost: 'לא יצא לפועל', spam: 'ספאם' });
export const SOURCE_HE = Object.freeze({ form: 'טופס באתר', chat: 'צ׳אט באתר', fb_lead: 'ליד מפייסבוק', whatsapp: 'וואטסאפ', telegram: 'טלגרם', messenger: 'מסנג׳ר' });
const STATUS_ORDER = ['new', 'open', 'won', 'lost', 'spam'];
const SOURCE_ORDER = ['form', 'chat', 'fb_lead', 'whatsapp', 'telegram', 'messenger'];
const VIEWS = [
  ['inbox', 'פניות', 'inbox'],
  ['dash', 'לוח בקרה', 'chart'],
  ['settings', 'הגדרות', 'gear'],
];
const ICONS = {
  inbox: '<path d="M4 13h4l2 3h4l2-3h4"/><path d="M4 13 6.5 5h11L20 13v6H4z"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
  phone: '<path d="M4 5c0 8 7 15 15 15l1.5-3.5-4-2-2 2c-2.5-1.5-4.5-3.5-6-6l2-2-2-4L5 3C4.4 3.5 4 4.2 4 5z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/>',
  out: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
  bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l2 3H4l2-3z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  down: '<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.01"/>',
};
const ico = (n, size = 20) =>
  `<svg class="sui-i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[n] || ''}</svg>`;
const GOOGLE_G =
  '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59A14.5 14.5 0 0 1 9.77 24c0-1.6.27-3.14.76-4.59l-7.98-6.19A23.94 23.94 0 0 0 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';

/* ------------------------------- formatting ------------------------------- */

const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => new Intl.NumberFormat('he-IL').format(Number(n) || 0);

/** "לפני 5 דקות" / "אתמול, 14:03" / "3.11.2026". */
export function timeAgo(ms, nowMs = Date.now()) {
  if (!ms) return '';
  const diff = Math.max(0, nowMs - ms);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'לפני רגע';
  if (min === 1) return 'לפני דקה';
  if (min < 60) return `לפני ${min} דקות`;
  const hr = Math.round(min / 60);
  if (hr === 1) return 'לפני שעה';
  if (hr < 24) return `לפני ${hr} שעות`;
  const d = new Date(ms);
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  if (hr < 48) return `אתמול, ${time}`;
  return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric' });
}

/** Seconds -> Hebrew duration. Returns '' for null, so the caller can print "אין נתון" instead of 0. */
export function durationHe(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '';
  const s = Math.max(0, Math.round(Number(sec)));
  if (s < 60) return `${s} שנ׳`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} דק׳`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem ? `${h} ש׳ ${rem} דק׳` : `${h} שעות`;
  const d = Math.floor(h / 24);
  return `${d} ימים`;
}

/** he-IL "3.11" for a chart row label. */
const dayLabel = (date) => {
  const p = String(date).split('-');
  return p.length === 3 ? `${Number(p[2])}.${Number(p[1])}` : date;
};

/* ---------------------------- the Firebase backend ---------------------------- */

/**
 * The real backend: Firebase Auth (Google), the callables, and FCM.
 * Everything the panel needs is behind this object, so the Playwright tests can hand the panel a
 * mock instead and never touch Google.
 */
export function createFirebaseBackend({ firebaseConfig, region = 'europe-west1', sdkBase = DEFAULT_SDK_BASE, vapidKey = '', swPath = '/firebase-messaging-sw.js' } = {}) {
  if (!firebaseConfig || !firebaseConfig.projectId) throw new Error('createPanel: firebaseConfig חסר');
  let mods = null;
  let app = null;
  let auth = null;
  let fns = null;
  const authCbs = new Set();
  let user = null;

  async function ready() {
    if (mods) return mods;
    const [appM, authM, fnM] = await Promise.all([
      import(`${sdkBase}/firebase-app.js`),
      import(`${sdkBase}/firebase-auth.js`),
      import(`${sdkBase}/firebase-functions.js`),
    ]);
    mods = { appM, authM, fnM };
    app = appM.initializeApp(firebaseConfig);
    auth = authM.getAuth(app);
    fns = fnM.getFunctions(app, region);
    authM.onAuthStateChanged(auth, (u) => {
      user = u ? { uid: u.uid, name: u.displayName || '', email: u.email || '' } : null;
      authCbs.forEach((cb) => cb(user));
    });
    return mods;
  }

  return {
    ready,
    onAuth(cb) {
      authCbs.add(cb);
      if (mods) cb(user);
      return () => authCbs.delete(cb);
    },
    async signIn() {
      await ready();
      const { GoogleAuthProvider, signInWithPopup } = mods.authM;
      await signInWithPopup(auth, new GoogleAuthProvider());
    },
    async signOut() {
      await ready();
      await mods.authM.signOut(auth);
    },
    async call(name, data) {
      await ready();
      try {
        const res = await mods.fnM.httpsCallable(fns, name)(data || {});
        return res.data;
      } catch (e) {
        // The server always sends a Hebrew `message`.
        throw Object.assign(new Error((e && e.message) || 'אירעה שגיאה. נסו שוב מאוחר יותר.'), { code: e && e.code });
      }
    },
    push: {
      /** What the browser can actually do. iOS web push needs the PWA installed first. */
      capability() {
        const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const standalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
        const api = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
        return { ios, standalone, api, needsInstall: ios && !standalone, permission: api ? Notification.permission : 'unsupported' };
      },
      async enable(call) {
        const cap = this.capability();
        if (!cap.api) throw new Error('הדפדפן הזה לא תומך בהתראות.');
        if (cap.needsInstall) throw new Error('באייפון ובאייפד צריך קודם להתקין את הלוח למסך הבית, ואז לאשר התראות.');
        if (!vapidKey) throw new Error('חסר מפתח VAPID בהגדרות הלוח. ראו SETUP.md סעיף 9.');
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('ההתראות נשארו כבויות. אפשר לאשר אותן בהגדרות הדפדפן.');
        const reg = await navigator.serviceWorker.register(swPath, { scope: '/' });
        await ready();
        const msgM = await import(`${sdkBase}/firebase-messaging.js`);
        const messaging = msgM.getMessaging(app);
        const token = await msgM.getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
        if (!token) throw new Error('לא התקבל מזהה התראות מהדפדפן. נסו שוב.');
        const label = cap.ios ? 'אייפון' : /Android/.test(navigator.userAgent) ? 'אנדרואיד' : 'מחשב';
        await call('registerPush', { token, platform: cap.ios ? 'ios-pwa' : /Android/.test(navigator.userAgent) ? 'android' : 'web', label });
        try {
          localStorage.setItem('sui.pushToken', token);
        } catch (_) {
          /* private mode */
        }
        return { enabled: true };
      },
      async disable(call) {
        let token = '';
        try {
          token = localStorage.getItem('sui.pushToken') || '';
        } catch (_) {
          token = '';
        }
        if (token) await call('unregisterPush', { token });
        try {
          localStorage.removeItem('sui.pushToken');
        } catch (_) {
          /* private mode */
        }
        return { enabled: false };
      },
      isOn() {
        try {
          return !!localStorage.getItem('sui.pushToken');
        } catch (_) {
          return false;
        }
      },
    },
  };
}

/* --------------------------------- the panel -------------------------------- */

export function createPanel(opts = {}) {
  const {
    mount,
    siteId = 'main',
    siteName = 'הלוח שלי',
    accent = '',
    theme = '',
    now = () => Date.now(),
    formSnippet = '',
  } = opts;
  if (!mount) throw new Error('createPanel: mount חסר');
  const backend = opts.backend || createFirebaseBackend(opts);

  const state = {
    view: 'inbox',
    user: null,
    booted: false,
    loading: false,
    error: '',
    denied: false,
    leads: [],
    filter: { status: '', source: '' },
    metrics: null,
    metricsDays: 30,
    metricsError: '',
    pushOn: false,
    pushMsg: '',
    installReady: false,
    openNote: '',
  };

  /* ---- shell ---- */
  const root = document.createElement('div');
  root.className = 'sui-root';
  if (theme) root.dataset.theme = theme;
  const style = document.createElement('style');
  style.textContent = PANEL_CSS + (accent ? `\n.sui-root{--sui-accent:${accent};--sui-btn:${accent}}` : '');
  root.appendChild(style);
  const shell = document.createElement('div');
  shell.className = 'sui-shell';
  root.appendChild(shell);
  const toast = document.createElement('div');
  toast.className = 'sui-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  root.appendChild(toast);
  mount.appendChild(root);

  let toastTimer = null;
  function say(text) {
    toast.textContent = text;
    toast.dataset.show = 'true';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.dataset.show = 'false'), 2600);
  }

  /* ---- rendering ---- */

  const navHtml = () => `
    <nav class="sui-nav" aria-label="ניווט">
      ${VIEWS.map(([id, label, icon]) => `<button type="button" data-act="view" data-view="${id}" ${state.view === id ? 'aria-current="page"' : ''}>${ico(icon)}<span>${label}</span></button>`).join('')}
    </nav>`;

  function signedOutHtml() {
    return `<div class="sui-signin">
      <h1 class="sui-h1">${esc(siteName)}</h1>
      <p>הלוח פתוח לבעל האתר בלבד. התחברו עם חשבון Google כדי לראות את הפניות.</p>
      <button type="button" class="sui-btn sui-btn-ghost" data-act="signin">${GOOGLE_G}<span>התחברות עם Google</span></button>
      ${state.error ? `<div class="sui-note sui-isbad">${ico('info')}<p>${esc(state.error)}</p></div>` : ''}
    </div>`;
  }

  function deniedHtml() {
    return `<div class="sui-signin">
      <h1 class="sui-h1">אין הרשאה</h1>
      <p>החשבון ${esc(state.user ? state.user.email : '')} אינו בעל האתר, ולכן אין כאן מה להציג.</p>
      <button type="button" class="sui-btn sui-btn-ghost" data-act="signout">${ico('out')}<span>התנתקות</span></button>
    </div>`;
  }

  function leadHtml(l) {
    const title = l.name || l.phone || l.email || 'פנייה ללא שם';
    const extra = Object.entries(l.fields || {});
    const utm = Object.entries(l.utm || {});
    return `<li class="sui-lead" data-status="${esc(l.status)}" data-lead="${esc(l.leadId)}">
      <div class="sui-spread">
        <h3>${esc(title)}</h3>
        <span class="sui-tag sui-${esc(l.status)}">${esc(STATUS_HE[l.status] || l.status)}</span>
      </div>
      <p class="sui-meta">
        <span class="sui-tag">${esc(SOURCE_HE[l.source] || l.source)}</span>
        <span>${esc(timeAgo(l.createdAt, now()))}</span>
        ${l.resubmits ? `<span class="sui-tag sui-open">נשלח שוב ${num(l.resubmits)} פעמים</span>` : ''}
      </p>
      ${l.message ? `<p class="sui-msg">${esc(l.message)}</p>` : ''}
      ${
        extra.length || utm.length || l.pageUrl
          ? `<dl class="sui-kv">
        ${extra.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
        ${l.pageUrl ? `<dt>עמוד</dt><dd class="sui-ltr">${esc(l.pageUrl)}</dd>` : ''}
        ${utm.length ? `<dt>מקור קמפיין</dt><dd class="sui-ltr">${esc(utm.map(([k, v]) => `${k}=${v}`).join(' · '))}</dd>` : ''}
      </dl>`
          : ''
      }
      <div class="sui-actions">
        ${l.phone ? `<a class="sui-btn sui-btn-sm" href="tel:${esc(l.phone)}">${ico('phone', 18)}<span>התקשרו</span></a>` : ''}
        ${l.email ? `<a class="sui-btn sui-btn-sm sui-btn-ghost" href="mailto:${esc(l.email)}">${ico('mail', 18)}<span>מייל</span></a>` : ''}
        <button type="button" class="sui-btn sui-btn-sm sui-btn-ghost" data-act="copy" data-lead="${esc(l.leadId)}">${ico('copy', 18)}<span>העתקת פרטים</span></button>
      </div>
      <div class="sui-row">
        <label class="sui-label" for="st-${esc(l.leadId)}">סטטוס</label>
        <select class="sui-select sui-grow" id="st-${esc(l.leadId)}" data-act="status" data-lead="${esc(l.leadId)}">
          ${STATUS_ORDER.map((s) => `<option value="${s}" ${l.status === s ? 'selected' : ''}>${esc(STATUS_HE[s])}</option>`).join('')}
        </select>
      </div>
      <div class="sui-field">
        <label class="sui-label" for="nt-${esc(l.leadId)}">הערה פנימית</label>
        <textarea class="sui-area" id="nt-${esc(l.leadId)}" data-note="${esc(l.leadId)}" placeholder="מה נאמר בשיחה, מה השלב הבא…">${esc(l.assignedNote || '')}</textarea>
        <button type="button" class="sui-btn sui-btn-sm sui-btn-ghost" data-act="note" data-lead="${esc(l.leadId)}">שמירת ההערה</button>
      </div>
    </li>`;
  }

  function inboxHtml() {
    const chips = [['', 'הכול'], ...STATUS_ORDER.map((s) => [s, STATUS_HE[s]])];
    return `<h1 class="sui-h1">פניות</h1>
      <p class="sui-sub">${state.loading ? 'טוען…' : `${num(state.leads.length)} פניות${state.filter.status || state.filter.source ? ' בסינון הנוכחי' : ''}`}</p>
      <div class="sui-chips" role="group" aria-label="סינון לפי סטטוס">
        ${chips.map(([v, label]) => `<button type="button" class="sui-chip" data-act="filter-status" data-value="${v}" aria-pressed="${state.filter.status === v}">${esc(label)}</button>`).join('')}
      </div>
      <div class="sui-field" style="margin:10px 0 14px">
        <label class="sui-label" for="sui-source">מקור</label>
        <select class="sui-select" id="sui-source" data-act="filter-source">
          <option value="">כל המקורות</option>
          ${SOURCE_ORDER.map((s) => `<option value="${s}" ${state.filter.source === s ? 'selected' : ''}>${esc(SOURCE_HE[s])}</option>`).join('')}
        </select>
      </div>
      ${state.error ? `<div class="sui-note sui-isbad">${ico('info')}<p>${esc(state.error)}</p></div>` : ''}
      ${state.loading ? '<div class="sui-stack"><div class="sui-skel"></div><div class="sui-skel"></div><div class="sui-skel"></div></div>' : ''}
      ${!state.loading && !state.leads.length ? `<div class="sui-empty"><p>אין פניות להצגה.</p><p>כשמישהו ימלא את הטופס באתר, הפנייה תופיע כאן.</p></div>` : ''}
      <ul class="sui-list">${state.leads.map(leadHtml).join('')}</ul>`;
  }

  function barsHtml(rows, maxLabel = '') {
    const max = Math.max(1, ...rows.map((r) => (r.value === null ? 0 : r.value)));
    return `<ul class="sui-bars">${rows
      .map(
        (r) => `<li class="sui-bar ${r.value === null ? 'sui-nodata' : ''}">
          <span>${esc(r.label)}</span>
          <i style="${r.value === null ? '' : `width:${Math.round(((r.value || 0) / max) * 100)}%`}" role="presentation"></i>
          <b>${r.value === null ? '—' : num(r.value)}</b>
        </li>`
      )
      .join('')}${maxLabel ? `<li class="sui-meta">${esc(maxLabel)}</li>` : ''}</ul>`;
  }

  function dashHtml() {
    const m = state.metrics;
    const ranges = [7, 30, 90];
    const head = `<h1 class="sui-h1">לוח בקרה</h1>
      <p class="sui-sub">כל המספרים כאן נמדדים במערכת עצמה. מה שאי אפשר למדוד — כתוב במפורש שאינו זמין.</p>
      <div class="sui-chips" role="group" aria-label="טווח">
        ${ranges.map((d) => `<button type="button" class="sui-chip" data-act="range" data-value="${d}" aria-pressed="${state.metricsDays === d}">${d} ימים</button>`).join('')}
      </div>`;
    if (state.metricsError) return head + `<div class="sui-note sui-isbad" style="margin-top:14px">${ico('info')}<p>${esc(state.metricsError)}</p></div>`;
    if (!m) return head + '<div class="sui-stack" style="margin-top:14px"><div class="sui-skel"></div><div class="sui-skel"></div></div>';
    const t = m.totals;
    const stat = (k, v, note) => `<div class="sui-stat"><span class="sui-k">${esc(k)}</span><span class="sui-v">${v}${note ? ` <small>${esc(note)}</small>` : ''}</span></div>`;
    const noData = '<span style="font-size:1rem;font-weight:600;color:var(--sui-muted)">אין נתון</span>';
    return (
      head +
      `<div class="sui-stats" style="margin-top:14px">
        ${stat('פניות', num(t.leads))}
        ${stat('שיחות', num(t.conversations))}
        ${stat('זמן תגובה ממוצע', t.responseAvgSec === null ? noData : esc(durationHe(t.responseAvgSec)), t.responseAvgSec === null ? '' : `על ${num(t.responseSampleSize)} פניות`)}
        ${stat('אחוז סגירה', t.winRate === null ? noData : esc(t.winRate) + '%', t.winRate === null ? '' : `על ${num(t.winRateSampleSize)} שנסגרו`)}
      </div>
      <h2 class="sui-h2">פניות לפי יום</h2>
      ${barsHtml(m.days.map((d) => ({ label: dayLabel(d.date), value: d.computed ? d.leads : null })), 'מקווקו = היום עדיין לא חושב')}
      <h2 class="sui-h2">פניות לפי מקור</h2>
      ${barsHtml(SOURCE_ORDER.filter((s) => (t.bySource[s] || 0) > 0).map((s) => ({ label: SOURCE_HE[s], value: t.bySource[s] })))}
      ${SOURCE_ORDER.every((s) => !(t.bySource[s] || 0)) ? '<p class="sui-meta">אין פניות בטווח הזה.</p>' : ''}
      <h2 class="sui-h2">משפך הסטטוסים</h2>
      ${barsHtml(STATUS_ORDER.map((s) => ({ label: STATUS_HE[s], value: t.byStatus[s] || 0 })))}
      <h2 class="sui-h2">מה לא זמין, ולמה</h2>
      <div class="sui-note sui-iswarn">${ico('info')}<div><p>כדי לא להציג מספר שאינו אמיתי:</p><ul>
        ${(m.unavailable || []).map((u) => `<li>${esc(u.reason)}${u.days && u.days.length ? ` (${esc(u.days.map(dayLabel).join(', '))})` : ''}</li>`).join('')}
      </ul></div></div>`
    );
  }

  function settingsHtml() {
    const cap = backend.push && backend.push.capability ? backend.push.capability() : { api: false, ios: false, needsInstall: false, permission: 'unsupported' };
    const snippet =
      formSnippet ||
      `<script type="module">
  import { mountLeadForm } from '/suite/web/widgets/lead-form.js';
  mountLeadForm({ mount: document.querySelector('#lead-form'), endpoint: 'https://europe-west1-PROJECT_ID.cloudfunctions.net/leadForm', siteId: '${siteId}' });
<\/script>`;
    return `<h1 class="sui-h1">הגדרות</h1>
      <p class="sui-sub">מחוברים כ-${esc(state.user ? state.user.email : '')}</p>

      <h2 class="sui-h2">התראות לנייד</h2>
      <div class="sui-card sui-stack">
        <div class="sui-spread">
          <div class="sui-grow"><b>התראה על פנייה חדשה ועל הודעה חדשה</b>
            <p class="sui-meta">${esc(state.pushOn ? 'ההתראות דלוקות במכשיר הזה.' : 'ההתראות כבויות במכשיר הזה.')}</p></div>
          ${ico('bell')}
        </div>
        <div class="sui-note">${ico('info')}<div>
          <p><b>באייפון ובאייפד:</b> התראות באינטרנט עובדות רק אחרי שמתקינים את הלוח למסך הבית — Safari → שיתוף → «הוספה למסך הבית», ואז לפתוח את הלוח מהמסך הבית ולאשר התראות. בלי זה אין התראות, וזו מגבלה של אפל, לא באג.</p>
          ${cap.needsInstall ? '<p><b>במכשיר הזה:</b> הלוח עוד לא מותקן למסך הבית, ולכן אי אפשר להדליק התראות.</p>' : ''}
          ${!cap.api ? '<p><b>במכשיר הזה:</b> הדפדפן אינו תומך בהתראות בכלל.</p>' : ''}
          ${cap.permission === 'denied' ? '<p><b>במכשיר הזה:</b> חסמתם התראות לאתר. צריך לאשר אותן בהגדרות הדפדפן.</p>' : ''}
        </div></div>
        ${state.pushMsg ? `<div class="sui-note ${/נכשל|אי אפשר|חסר|לא תומך|נשארו/.test(state.pushMsg) ? 'sui-isbad' : ''}">${ico('info')}<p>${esc(state.pushMsg)}</p></div>` : ''}
        <div class="sui-actions">
          <button type="button" class="sui-btn" data-act="push-on" ${state.pushOn || !cap.api || cap.needsInstall ? 'disabled' : ''}>הדלקת התראות</button>
          <button type="button" class="sui-btn sui-btn-ghost" data-act="push-off" ${state.pushOn ? '' : 'disabled'}>כיבוי התראות</button>
        </div>
        ${state.installReady ? `<button type="button" class="sui-btn sui-btn-ghost sui-btn-block" data-act="install">${ico('down')}<span>התקנה למסך הבית</span></button>` : ''}
      </div>

      <h2 class="sui-h2">האתר</h2>
      <div class="sui-card sui-stack">
        <dl class="sui-kv"><dt>מזהה אתר</dt><dd class="sui-ltr">${esc(siteId)}</dd><dt>שם</dt><dd>${esc(siteName)}</dd></dl>
        <div class="sui-field">
          <label class="sui-label" for="sui-snippet">קוד ההטמעה של טופס הפניות</label>
          <textarea class="sui-area sui-ltr" id="sui-snippet" rows="5" readonly>${esc(snippet)}</textarea>
          <button type="button" class="sui-btn sui-btn-sm sui-btn-ghost" data-act="copy-snippet">${ico('copy', 18)}<span>העתקת הקוד</span></button>
        </div>
      </div>

      <h2 class="sui-h2">חשבון</h2>
      <button type="button" class="sui-btn sui-btn-ghost sui-btn-block" data-act="signout">${ico('out')}<span>התנתקות</span></button>`;
  }

  function render() {
    const body = !state.booted
      ? '<div class="sui-stack"><div class="sui-skel"></div><div class="sui-skel"></div></div>'
      : !state.user
        ? signedOutHtml()
        : state.denied
          ? deniedHtml()
          : state.view === 'dash'
            ? dashHtml()
            : state.view === 'settings'
              ? settingsHtml()
              : inboxHtml();
    const chrome = state.user && !state.denied;
    shell.innerHTML = `
      ${chrome ? `<div class="sui-side"><div class="sui-sidehead sui-brand"><span class="sui-dot"></span><b>${esc(siteName)}</b></div>${navHtml()}</div>` : ''}
      <div class="sui-grow">
        ${chrome ? `<header class="sui-top"><div class="sui-brand"><span class="sui-dot"></span><b>${esc(siteName)}</b></div><button type="button" class="sui-btn sui-btn-quiet sui-btn-sm" data-act="refresh">רענון</button></header>` : ''}
        <main class="sui-main" id="sui-main">${body}</main>
      </div>`;
  }

  /* ---- data ---- */

  async function loadLeads() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = { siteId, limit: 50 };
      if (state.filter.status) data.status = state.filter.status;
      if (state.filter.source) data.source = state.filter.source;
      const out = await backend.call('listLeads', data);
      state.leads = (out && out.leads) || [];
      state.denied = false;
    } catch (e) {
      if (e && e.code && /permission-denied/.test(String(e.code))) {
        state.denied = true;
      } else {
        state.error = (e && e.message) || 'לא הצלחנו לטעון את הפניות.';
      }
      state.leads = [];
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadMetrics() {
    state.metrics = null;
    state.metricsError = '';
    render();
    try {
      const to = new Date();
      const from = new Date(to.getTime() - (state.metricsDays - 1) * 86400000);
      const key = (d) => d.toISOString().slice(0, 10);
      state.metrics = await backend.call('getMetrics', { siteId, from: key(from), to: key(to) });
    } catch (e) {
      if (e && e.code && /permission-denied/.test(String(e.code))) state.denied = true;
      else state.metricsError = (e && e.message) || 'לא הצלחנו לטעון את המדדים.';
    } finally {
      render();
    }
  }

  async function setStatus(leadId, status) {
    try {
      await backend.call('updateLead', { leadId, status });
      const l = state.leads.find((x) => x.leadId === leadId);
      if (l) {
        l.status = status;
        if (!l.firstResponseAt && status !== 'new') l.firstResponseAt = now();
      }
      say('הסטטוס עודכן');
      if (state.filter.status && state.filter.status !== status) await loadLeads();
      else render();
    } catch (e) {
      say((e && e.message) || 'העדכון נכשל');
    }
  }

  async function saveNote(leadId) {
    const el = shell.querySelector(`[data-note="${leadId}"]`);
    const assignedNote = el ? el.value : '';
    try {
      await backend.call('updateLead', { leadId, assignedNote });
      const l = state.leads.find((x) => x.leadId === leadId);
      if (l) l.assignedNote = assignedNote;
      say('ההערה נשמרה');
    } catch (e) {
      say((e && e.message) || 'השמירה נכשלה');
    }
  }

  async function copyLead(leadId) {
    const l = state.leads.find((x) => x.leadId === leadId);
    if (!l) return;
    const text = [l.name, l.phone, l.email, l.message, l.pageUrl].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      say('הפרטים הועתקו');
    } catch (_) {
      say('הדפדפן לא אישר העתקה. סמנו והעתיקו ידנית.');
    }
  }

  /* ---- events ---- */

  shell.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'view') {
      state.view = el.dataset.view;
      render();
      if (state.view === 'dash' && !state.metrics) loadMetrics();
      return;
    }
    if (act === 'signin') {
      state.error = '';
      try {
        await backend.signIn();
      } catch (e) {
        state.error = (e && e.message) || 'ההתחברות נכשלה.';
        render();
      }
      return;
    }
    if (act === 'signout') {
      await backend.signOut();
      return;
    }
    if (act === 'refresh') {
      if (state.view === 'dash') loadMetrics();
      else loadLeads();
      return;
    }
    if (act === 'filter-status') {
      state.filter.status = el.dataset.value;
      loadLeads();
      return;
    }
    if (act === 'range') {
      state.metricsDays = Number(el.dataset.value) || 30;
      loadMetrics();
      return;
    }
    if (act === 'note') return saveNote(el.dataset.lead);
    if (act === 'copy') return copyLead(el.dataset.lead);
    if (act === 'copy-snippet') {
      const ta = shell.querySelector('#sui-snippet');
      try {
        await navigator.clipboard.writeText(ta ? ta.value : '');
        say('הקוד הועתק');
      } catch (_) {
        if (ta) ta.select();
        say('סמנו והעתיקו ידנית.');
      }
      return;
    }
    if (act === 'push-on') {
      state.pushMsg = 'מבקשים אישור להתראות…';
      render();
      try {
        await backend.push.enable((n, d) => backend.call(n, d));
        state.pushOn = true;
        state.pushMsg = 'ההתראות דלוקות. נשלח התראה על כל פנייה חדשה ועל כל הודעה חדשה.';
      } catch (e) {
        state.pushMsg = (e && e.message) || 'הדלקת ההתראות נכשלה.';
      }
      render();
      return;
    }
    if (act === 'push-off') {
      try {
        await backend.push.disable((n, d) => backend.call(n, d));
        state.pushOn = false;
        state.pushMsg = 'ההתראות כבויות במכשיר הזה.';
      } catch (e) {
        state.pushMsg = (e && e.message) || 'הכיבוי נכשל.';
      }
      render();
      return;
    }
    if (act === 'install') {
      if (installEvent) {
        installEvent.prompt();
        installEvent = null;
        state.installReady = false;
        render();
      }
      return;
    }
  });

  shell.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    if (el.dataset.act === 'status') return setStatus(el.dataset.lead, el.value);
    if (el.dataset.act === 'filter-source') {
      state.filter.source = el.value;
      loadLeads();
    }
  });

  /** The install prompt: kept until the owner presses the button in Settings. */
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    state.installReady = true;
    if (state.view === 'settings') render();
  });

  async function start() {
    render();
    backend.onAuth((user) => {
      state.user = user;
      state.booted = true;
      state.denied = false;
      state.pushOn = !!(backend.push && backend.push.isOn && backend.push.isOn());
      render();
      if (user) loadLeads();
      else state.leads = [];
    });
    await backend.ready();
    state.booted = true;
    render();
  }

  return {
    start,
    root,
    get state() {
      return state;
    },
    go(view) {
      state.view = view;
      render();
      if (view === 'dash' && !state.metrics) loadMetrics();
    },
    refresh: loadLeads,
    destroy() {
      root.remove();
    },
  };
}
