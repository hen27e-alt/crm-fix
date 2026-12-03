/**
 * mock-backend.js — an in-memory stand-in for the suite's callables.
 *
 * Used by index.html with `?mock=1` and by the Playwright tests. It answers `listLeads`,
 * `updateLead`, `getMetrics`, `registerPush` and `unregisterPush` with the same shapes the real
 * functions return (including the honest `unavailable` list), so the panel can be driven end to end
 * without a Firebase project — and so a test can prove the UI, not the network.
 *
 * It is NOT a security boundary and is never imported by the real panel entry point.
 */
const DAY = 86400000;
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createMockBackend(opts = {}) {
  const now = opts.now || (() => Date.now());
  const ownerEmail = opts.email || 'owner@example.com';
  let user = opts.signedIn === false ? null : { uid: 'owner1', name: 'בעלת האתר', email: ownerEmail };
  const cbs = new Set();
  let denied = opts.denied === true;
  let pushToken = '';

  const leads = opts.leads || [
    {
      leadId: 'L1',
      source: 'form',
      siteId: 'main',
      name: 'דנה לוי',
      phone: '+972521234567',
      email: 'dana@example.com',
      message: 'אשמח להצעת מחיר לשני טיפולים בשבוע הבא.',
      fields: { עיר: 'חיפה' },
      pageUrl: 'https://example.co.il/prices',
      utm: { utm_source: 'google', utm_medium: 'cpc' },
      status: 'new',
      assignedNote: '',
      resubmits: 0,
      createdAt: now() - 25 * 60000,
      updatedAt: now() - 25 * 60000,
      firstResponseAt: null,
    },
    {
      leadId: 'L2',
      source: 'whatsapp',
      siteId: 'main',
      name: 'יוסי כהן',
      phone: '+972547654321',
      email: '',
      message: 'יש מקום ביום חמישי?',
      fields: {},
      pageUrl: '',
      utm: {},
      status: 'open',
      assignedNote: 'התקשרתי, לחזור מחר',
      resubmits: 2,
      createdAt: now() - 3 * 3600000,
      updatedAt: now() - 2 * 3600000,
      firstResponseAt: now() - 2.5 * 3600000,
    },
    {
      leadId: 'L3',
      source: 'telegram',
      siteId: 'main',
      name: 'מיכל אברהם',
      phone: '',
      email: 'michal@example.com',
      message: '',
      fields: {},
      pageUrl: '',
      utm: {},
      status: 'won',
      assignedNote: '',
      resubmits: 0,
      createdAt: now() - 2 * DAY,
      updatedAt: now() - DAY,
      firstResponseAt: now() - 2 * DAY + 600000,
    },
  ];

  const calls = [];

  function metrics(data) {
    const to = data.to || dayKey(now());
    const from = data.from || dayKey(now() - 29 * DAY);
    const days = [];
    let t = Date.parse(from + 'T00:00:00Z');
    const end = Date.parse(to + 'T00:00:00Z');
    const bySource = { form: 0, chat: 0, fb_lead: 0, whatsapp: 0, telegram: 0, messenger: 0 };
    const byStatus = { new: 0, open: 0, won: 0, lost: 0, spam: 0 };
    let total = 0;
    let conversations = 0;
    const pendingDays = [];
    while (t <= end) {
      const date = dayKey(t);
      // the last day is deliberately "not computed yet", so the honesty path is visible
      const computed = t < end;
      if (!computed) {
        pendingDays.push(date);
        days.push({ date, computed: false, leads: null, conversations: null });
      } else {
        const n = (new Date(t).getUTCDate() % 4) + (date === dayKey(now() - DAY) ? 3 : 0);
        total += n;
        conversations += n > 2 ? 1 : 0;
        bySource.form += n;
        byStatus.new += n;
        days.push({ date, computed: true, leads: n, conversations: n > 2 ? 1 : 0, bySource: { form: n }, byStatus: { new: n }, responseMedianSec: 420, responseCount: n });
      }
      t += DAY;
    }
    byStatus.won = 2;
    byStatus.lost = 1;
    return {
      siteId: data.siteId || 'main',
      from,
      to,
      days,
      totals: {
        leads: total,
        conversations,
        bySource,
        byStatus,
        responseAvgSec: 540,
        responseSampleSize: 7,
        winRate: 67,
        winRateSampleSize: 3,
      },
      pendingDays,
      unavailable: [
        { metric: 'networks', reason: 'מדדי הרשתות החברתיות אינם זמינים: צריך חיבור מאושר לרשתות דרך ה-scheduler. לא מוצגים מספרים משוערים.' },
        { metric: 'siteVisits', reason: 'מספר הכניסות לאתר אינו נמדד במערכת הזו. אין מקור נתונים, ולכן אין מספר.' },
        ...(pendingDays.length ? [{ metric: 'pendingDays', reason: 'ימים שעדיין לא חושבו. הריכוז היומי רץ כל שעה; עד שהוא רץ אין נתון, ולא אפס.', days: pendingDays }] : []),
      ],
      computedDays: days.filter((d) => d.computed).length,
    };
  }

  return {
    calls,
    get leads() {
      return leads;
    },
    async ready() {
      return true;
    },
    onAuth(cb) {
      cbs.add(cb);
      setTimeout(() => cb(user), 0);
      return () => cbs.delete(cb);
    },
    async signIn() {
      user = { uid: 'owner1', name: 'בעלת האתר', email: ownerEmail };
      cbs.forEach((cb) => cb(user));
    },
    async signOut() {
      user = null;
      cbs.forEach((cb) => cb(null));
    },
    async call(name, data = {}) {
      calls.push({ name, data });
      if (denied) throw Object.assign(new Error('האזור הזה פתוח לבעל האתר בלבד.'), { code: 'functions/permission-denied' });
      if (name === 'listLeads') {
        let rows = leads.filter((l) => !data.status || l.status === data.status);
        rows = rows.filter((l) => !data.source || l.source === data.source);
        return { leads: rows.slice().sort((a, b) => b.createdAt - a.createdAt), siteId: data.siteId || 'main' };
      }
      if (name === 'updateLead') {
        const l = leads.find((x) => x.leadId === data.leadId);
        if (!l) throw Object.assign(new Error('הפנייה לא נמצאה.'), { code: 'functions/not-found' });
        if (data.status) l.status = data.status;
        if (data.assignedNote !== undefined) l.assignedNote = data.assignedNote;
        if (!l.firstResponseAt) l.firstResponseAt = now();
        l.updatedAt = now();
        return { leadId: l.leadId, status: l.status, updated: true };
      }
      if (name === 'getMetrics') return metrics(data);
      if (name === 'registerPush') {
        pushToken = data.token || 'mock-token';
        return { tokenId: 'mock', platform: data.platform || 'web', topics: { newLead: true, newMessage: true }, registered: true };
      }
      if (name === 'unregisterPush') {
        pushToken = '';
        return { tokenId: 'mock', removed: true };
      }
      throw Object.assign(new Error('פונקציה לא מוכרת: ' + name), { code: 'functions/not-found' });
    },
    push: {
      capability: () => ({ ios: opts.ios === true, standalone: false, api: opts.pushApi !== false, needsInstall: opts.ios === true, permission: 'default' }),
      async enable(call) {
        if (opts.ios === true) throw new Error('באייפון ובאייפד צריך קודם להתקין את הלוח למסך הבית, ואז לאשר התראות.');
        await call('registerPush', { token: 'mock-token-'.padEnd(80, 'x'), platform: 'web', label: 'מחשב' });
        pushToken = 'mock';
        return { enabled: true };
      },
      async disable(call) {
        await call('unregisterPush', { token: 'mock-token-'.padEnd(80, 'x') });
        pushToken = '';
        return { enabled: false };
      },
      isOn: () => !!pushToken,
    },
    setDenied(v) {
      denied = v;
    },
    /** Lets a test simulate a new lead arriving from the form widget. */
    addLead(lead) {
      leads.unshift({
        leadId: 'L' + (leads.length + 1),
        source: 'form',
        siteId: 'main',
        name: '',
        phone: '',
        email: '',
        message: '',
        fields: {},
        pageUrl: '',
        utm: {},
        status: 'new',
        assignedNote: '',
        resubmits: 0,
        createdAt: now(),
        updatedAt: now(),
        firstResponseAt: null,
        ...lead,
      });
    },
  };
}
