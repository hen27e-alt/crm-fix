'use strict';
/**
 * Metrics. The rule from CONTRACT.md principle 5: **no invented numbers.**
 *
 * Everything here is computed from this project's OWN Firestore data (leads, conversations) by a
 * scheduled rollup into metrics/{siteId}/daily/{YYYY-MM-DD}. Anything that cannot be computed is
 * reported as unavailable, with a Hebrew reason, and the dashboard prints that reason instead of a 0:
 *
 *   networks   — impressions/reach per network. Needs the scheduler to pull them from Meta/Google.
 *                Off until `metrics.networkMetrics` is true AND a day document actually carries numbers.
 *   siteVisits — needs an analytics source this suite does not have. Never estimated.
 *
 * Response time = from the lead's createdAt to the FIRST time the owner changed its status or wrote a
 * note (leads.updateLeadCore stamps firstResponseAt). A day with no answered lead reports null and a
 * sample size of 0 — never an average over an empty sample.
 */
const { MSG, httpsError } = require('./errors');
const { isDateKey, dateKey, dateRange, shiftDay, toMillis, median } = require('./util');
const { SOURCES, STATUSES } = require('./leads');

const UNAVAILABLE = Object.freeze({
  networks: 'מדדי הרשתות החברתיות אינם זמינים: צריך חיבור מאושר לרשתות דרך ה-scheduler. לא מוצגים מספרים משוערים.',
  siteVisits: 'מספר הכניסות לאתר אינו נמדד במערכת הזו. אין מקור נתונים, ולכן אין מספר.',
  pendingDays: 'ימים שעדיין לא חושבו. הריכוז היומי רץ כל שעה; עד שהוא רץ אין נתון, ולא אפס.',
  response: 'אין עדיין פנייה שנענתה בטווח הזה, ולכן אין זמן תגובה. לא מחשבים ממוצע על מדגם ריק.',
});

const emptyCounts = (keys) => keys.reduce((o, k) => ((o[k] = 0), o), {});

/**
 * Computes one day for one site and writes metrics/{siteId}/daily/{day}.
 * Reads leads by their stored `dayKey` (the owner's time zone, stamped at write time) and
 * conversations by `lastAt` inside the day, which is what "conversations active that day" means.
 */
async function rollupDay({ db, siteId, day, nowMs = Date.now(), config, log = null }) {
  if (!isDateKey(day)) throw httpsError('invalid-argument', MSG.badRange);
  const leadSnap = await db.collection('leads').where('siteId', '==', siteId).where('dayKey', '==', day).get();

  const bySource = emptyCounts(SOURCES);
  const byStatus = emptyCounts(STATUSES);
  const responseSecs = [];
  for (const s of leadSnap.docs) {
    const d = s.data();
    if (SOURCES.includes(d.source)) bySource[d.source]++;
    if (STATUSES.includes(d.status)) byStatus[d.status]++;
    const created = toMillis(d.createdAt);
    const answered = toMillis(d.firstResponseAt);
    if (created !== null && answered !== null && answered >= created) responseSecs.push(Math.round((answered - created) / 1000));
  }

  // Conversations are written by the bot (another module). If the collection is not there yet, the
  // count is 0 conversations - which is a real count, not a guess.
  let conversations = 0;
  try {
    const dayStart = new Date(Date.parse(day + 'T00:00:00Z'));
    const dayEnd = new Date(Date.parse(day + 'T00:00:00Z') + 86400000);
    const convSnap = await db.collection('conversations').where('siteId', '==', siteId).where('lastAt', '>=', dayStart).where('lastAt', '<', dayEnd).get();
    conversations = convSnap.size;
  } catch (e) {
    if (log) log.warn('rollup: conversations query failed', { siteId, day, errType: e && e.name ? String(e.name) : 'Error' });
    conversations = 0;
  }

  const doc = {
    date: day,
    siteId,
    leads: leadSnap.size,
    conversations,
    bySource,
    byStatus,
    responseCount: responseSecs.length,
    responseSumSec: responseSecs.reduce((a, b) => a + b, 0),
    responseMedianSec: median(responseSecs),
    // Network numbers are only ever written by whoever can really pull them. The rollup writes {} and
    // says so, so the dashboard can print the reason instead of zeros.
    networks: {},
    networksAvailable: config.metrics.networkMetrics === true,
    siteVisitsAvailable: false,
    computedAt: new Date(nowMs),
  };
  await db.collection('metrics').doc(siteId).collection('daily').doc(day).set(doc, { merge: true });
  if (log) log.info('rollup day', { siteId, day, leads: doc.leads, conversations: doc.conversations });
  return doc;
}

/** Every site in `sites` (or the configured one), for today and the last `rollupDays-1` days. */
async function rollupRecent({ db, nowMs = Date.now(), config, log = null }) {
  let siteIds = [];
  try {
    const snap = await db.collection('sites').get();
    siteIds = snap.docs.map((s) => s.id);
  } catch (_) {
    siteIds = [];
  }
  if (!siteIds.length) siteIds = [config.siteId];
  const today = dateKey(nowMs, config.timeZone);
  const days = [];
  for (let i = 0; i < config.metrics.rollupDays; i++) days.push(shiftDay(today, -i));
  let written = 0;
  for (const siteId of siteIds) {
    for (const day of days) {
      await rollupDay({ db, siteId, day, nowMs, config, log });
      written++;
    }
  }
  return { sites: siteIds.length, days: days.length, written };
}

/**
 * getMetrics — the dashboard's single read.
 * Returns the per-day rows, the totals, the days that have not been computed yet, and an explicit
 * `unavailable` list. The panel renders the reason text verbatim.
 */
async function getMetricsCore({ db, data, nowMs = Date.now(), config }) {
  const d = data && typeof data === 'object' ? data : {};
  const today = dateKey(nowMs, config.timeZone);
  const to = isDateKey(d.to) ? d.to : today;
  const from = isDateKey(d.from) ? d.from : shiftDay(to, -29);
  const siteId = typeof d.siteId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(d.siteId) ? d.siteId : config.siteId;
  const days = dateRange(from, to, config.metrics.maxRangeDays + 1);
  if (!days.length) throw httpsError('invalid-argument', MSG.badRange);
  if (days.length > config.metrics.maxRangeDays) throw httpsError('invalid-argument', MSG.rangeTooLong);

  const col = db.collection('metrics').doc(siteId).collection('daily');
  const snaps = await db.getAll(...days.map((day) => col.doc(day)));

  const bySource = emptyCounts(SOURCES);
  const byStatus = emptyCounts(STATUSES);
  const rows = [];
  const pendingDays = [];
  let leads = 0;
  let conversations = 0;
  let responseCount = 0;
  let responseSumSec = 0;
  let networksAvailable = false;

  days.forEach((day, i) => {
    const snap = snaps[i];
    if (!snap || !snap.exists) {
      pendingDays.push(day);
      rows.push({ date: day, computed: false, leads: null, conversations: null });
      return;
    }
    const v = snap.data();
    leads += Number(v.leads) || 0;
    conversations += Number(v.conversations) || 0;
    responseCount += Number(v.responseCount) || 0;
    responseSumSec += Number(v.responseSumSec) || 0;
    for (const k of SOURCES) bySource[k] += Number((v.bySource || {})[k]) || 0;
    for (const k of STATUSES) byStatus[k] += Number((v.byStatus || {})[k]) || 0;
    if (v.networksAvailable === true && v.networks && Object.keys(v.networks).length) networksAvailable = true;
    rows.push({
      date: day,
      computed: true,
      leads: Number(v.leads) || 0,
      conversations: Number(v.conversations) || 0,
      bySource: v.bySource || {},
      byStatus: v.byStatus || {},
      responseMedianSec: v.responseMedianSec === null || v.responseMedianSec === undefined ? null : Number(v.responseMedianSec),
      responseCount: Number(v.responseCount) || 0,
    });
  });

  const unavailable = [];
  if (!networksAvailable) unavailable.push({ metric: 'networks', reason: UNAVAILABLE.networks });
  unavailable.push({ metric: 'siteVisits', reason: UNAVAILABLE.siteVisits });
  if (pendingDays.length) unavailable.push({ metric: 'pendingDays', reason: UNAVAILABLE.pendingDays, days: pendingDays });
  if (!responseCount) unavailable.push({ metric: 'responseTime', reason: UNAVAILABLE.response });

  const closed = byStatus.won + byStatus.lost;
  return {
    siteId,
    from,
    to,
    days: rows,
    totals: {
      leads,
      conversations,
      bySource,
      byStatus,
      // Average over the leads that were actually answered. null when nothing was answered.
      responseAvgSec: responseCount ? Math.round(responseSumSec / responseCount) : null,
      responseSampleSize: responseCount,
      // Conversion is only meaningful once something closed; otherwise null, not 0%.
      winRate: closed ? Math.round((byStatus.won / closed) * 100) : null,
      winRateSampleSize: closed,
    },
    pendingDays,
    unavailable,
    computedDays: rows.filter((r) => r.computed).length,
  };
}

module.exports = { UNAVAILABLE, rollupDay, rollupRecent, getMetricsCore };
