'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config } = require('./helpers/fixtures');
const metrics = require('../src/metrics');
const { MSG } = require('../src/errors');

const cfg = config();
// 2026-12-01 12:00 Asia/Jerusalem
const NOW = Date.parse('2026-12-01T10:00:00Z');
const DAY = '2026-12-01';

const seedLead = (db, id, over = {}) =>
  db.seed(`leads/${id}`, {
    siteId: 'site1',
    source: 'form',
    status: 'new',
    dayKey: DAY,
    createdAt: new Date(NOW),
    firstResponseAt: null,
    ...over,
  });

test('rollupDay counts leads, sources and the status funnel for one day and one site', async () => {
  const db = new FakeFirestore();
  seedLead(db, 'a');
  seedLead(db, 'b', { source: 'whatsapp', status: 'open' });
  seedLead(db, 'c', { source: 'whatsapp', status: 'won' });
  seedLead(db, 'd', { status: 'lost' });
  seedLead(db, 'e', { dayKey: '2026-11-30' }); // another day
  seedLead(db, 'f', { siteId: 'site2' }); // another site
  const doc = await metrics.rollupDay({ db, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  assert.equal(doc.leads, 4);
  assert.equal(doc.bySource.form, 2);
  assert.equal(doc.bySource.whatsapp, 2);
  assert.equal(doc.bySource.telegram, 0);
  assert.deepEqual(doc.byStatus, { new: 1, open: 1, won: 1, lost: 1, spam: 0 });
  assert.deepEqual(db.read(`metrics/site1/daily/${DAY}`).bySource, doc.bySource);
});

test('rollupDay counts the conversations that were active that day', async () => {
  const db = new FakeFirestore();
  db.seed('conversations/c1', { siteId: 'site1', lastAt: new Date(Date.parse(DAY + 'T08:00:00Z')) });
  db.seed('conversations/c2', { siteId: 'site1', lastAt: new Date(Date.parse(DAY + 'T23:59:00Z')) });
  db.seed('conversations/c3', { siteId: 'site1', lastAt: new Date(Date.parse('2026-11-30T08:00:00Z')) });
  db.seed('conversations/c4', { siteId: 'site2', lastAt: new Date(Date.parse(DAY + 'T08:00:00Z')) });
  const doc = await metrics.rollupDay({ db, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  assert.equal(doc.conversations, 2);
});

test('response time: only answered leads count, and an unanswered day reports null', async () => {
  const db = new FakeFirestore();
  seedLead(db, 'a', { firstResponseAt: new Date(NOW + 60e3) }); // 60s
  seedLead(db, 'b', { firstResponseAt: new Date(NOW + 180e3) }); // 180s
  seedLead(db, 'c', { firstResponseAt: new Date(NOW + 300e3) }); // 300s
  seedLead(db, 'd'); // never answered
  const doc = await metrics.rollupDay({ db, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  assert.equal(doc.responseCount, 3);
  assert.equal(doc.responseSumSec, 540);
  assert.equal(doc.responseMedianSec, 180);

  const db2 = new FakeFirestore();
  seedLead(db2, 'x');
  const doc2 = await metrics.rollupDay({ db: db2, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  assert.equal(doc2.responseCount, 0);
  assert.equal(doc2.responseMedianSec, null, 'no sample means null, never 0');
});

test('a day with no data at all is written as real zeros, not left missing', async () => {
  const db = new FakeFirestore();
  const doc = await metrics.rollupDay({ db, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  assert.equal(doc.leads, 0);
  assert.equal(doc.conversations, 0);
  assert.equal(doc.networksAvailable, false);
  assert.deepEqual(doc.networks, {});
  assert.equal(doc.siteVisitsAvailable, false);
});

test('rollupDay refuses a date that is not YYYY-MM-DD', async () => {
  const db = new FakeFirestore();
  for (const bad of ['1/12/2026', '2026-13-01', 'today', '']) {
    await assert.rejects(() => metrics.rollupDay({ db, siteId: 'site1', day: bad, nowMs: NOW, config: cfg }), (e) => e.message === MSG.badRange);
  }
});

test('rollupRecent covers every site in `sites` for the configured number of days', async () => {
  const db = new FakeFirestore();
  db.seed('sites/site1', { name: 'אתר א' });
  db.seed('sites/site2', { name: 'אתר ב' });
  const out = await metrics.rollupRecent({ db, nowMs: NOW, config: cfg });
  assert.deepEqual(out, { sites: 2, days: 3, written: 6 });
  assert.ok(db.read('metrics/site2/daily/2026-11-29'));
  assert.ok(db.read('metrics/site1/daily/2026-12-01'));
});

test('rollupRecent falls back to the configured site when `sites` is empty', async () => {
  const db = new FakeFirestore();
  const out = await metrics.rollupRecent({ db, nowMs: NOW, config: cfg });
  assert.equal(out.sites, 1);
  assert.ok(db.read('metrics/site1/daily/2026-12-01'));
});

test('the day key follows the owner\'s time zone, not UTC', async () => {
  const db = new FakeFirestore();
  // 22:30 UTC on 1 Dec is already 00:30 on 2 Dec in Jerusalem
  const out = await metrics.rollupRecent({ db, nowMs: Date.parse('2026-12-01T22:30:00Z'), config: cfg });
  assert.equal(out.days, 3);
  assert.ok(db.read('metrics/site1/daily/2026-12-02'), 'the rollup must use the Israeli date');
});

/* --------------------------------- getMetrics -------------------------------- */

const seedDay = (db, day, over = {}) =>
  db.seed(`metrics/site1/daily/${day}`, {
    date: day,
    siteId: 'site1',
    leads: 2,
    conversations: 1,
    bySource: { form: 2 },
    byStatus: { new: 1, won: 1 },
    responseCount: 2,
    responseSumSec: 200,
    responseMedianSec: 100,
    networks: {},
    networksAvailable: false,
    siteVisitsAvailable: false,
    ...over,
  });

test('getMetrics adds up the days it has and names the days it does not', async () => {
  const db = new FakeFirestore();
  seedDay(db, '2026-11-29');
  seedDay(db, '2026-11-30', { leads: 3, conversations: 0, bySource: { form: 1, whatsapp: 2 }, byStatus: { lost: 3 } });
  const out = await metrics.getMetricsCore({ db, data: { from: '2026-11-29', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.equal(out.totals.leads, 5);
  assert.equal(out.totals.conversations, 1);
  assert.equal(out.totals.bySource.form, 3);
  assert.equal(out.totals.bySource.whatsapp, 2);
  assert.deepEqual(out.totals.byStatus, { new: 1, open: 0, won: 1, lost: 3, spam: 0 });
  assert.deepEqual(out.pendingDays, ['2026-12-01']);
  assert.equal(out.days.length, 3);
  assert.equal(out.days[2].computed, false);
  assert.equal(out.days[2].leads, null, 'a day that was never computed shows null, not 0');
  assert.equal(out.computedDays, 2);
});

test('getMetrics: the average response time is over answered leads only, and null on an empty sample', async () => {
  const db = new FakeFirestore();
  seedDay(db, '2026-12-01', { responseCount: 3, responseSumSec: 900 });
  const out = await metrics.getMetricsCore({ db, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.equal(out.totals.responseAvgSec, 300);
  assert.equal(out.totals.responseSampleSize, 3);

  const db2 = new FakeFirestore();
  seedDay(db2, '2026-12-01', { responseCount: 0, responseSumSec: 0, responseMedianSec: null });
  const out2 = await metrics.getMetricsCore({ db: db2, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.equal(out2.totals.responseAvgSec, null);
  assert.ok(out2.unavailable.some((u) => u.metric === 'responseTime'));
});

test('the conversion rate is null until something actually closed', async () => {
  const db = new FakeFirestore();
  seedDay(db, '2026-12-01', { byStatus: { new: 4 } });
  const a = await metrics.getMetricsCore({ db, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.equal(a.totals.winRate, null);
  assert.equal(a.totals.winRateSampleSize, 0);

  const db2 = new FakeFirestore();
  seedDay(db2, '2026-12-01', { byStatus: { won: 1, lost: 3 } });
  const b = await metrics.getMetricsCore({ db: db2, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.equal(b.totals.winRate, 25);
  assert.equal(b.totals.winRateSampleSize, 4);
});

test('network metrics and site visits are reported as UNAVAILABLE with a Hebrew reason', async () => {
  const db = new FakeFirestore();
  seedDay(db, '2026-12-01');
  const out = await metrics.getMetricsCore({ db, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  const net = out.unavailable.find((u) => u.metric === 'networks');
  const visits = out.unavailable.find((u) => u.metric === 'siteVisits');
  assert.ok(net && /אינם זמינים/.test(net.reason));
  assert.ok(visits && /אין מקור נתונים/.test(visits.reason));
});

test('network metrics stop being "unavailable" only when a day really carries numbers', async () => {
  const db = new FakeFirestore();
  seedDay(db, '2026-12-01', { networksAvailable: true, networks: { facebook: { impressions: 120 } } });
  const out = await metrics.getMetricsCore({ db, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.ok(!out.unavailable.some((u) => u.metric === 'networks'));

  // the flag alone, with no numbers, is still unavailable
  const db2 = new FakeFirestore();
  seedDay(db2, '2026-12-01', { networksAvailable: true, networks: {} });
  const out2 = await metrics.getMetricsCore({ db: db2, data: { from: '2026-12-01', to: '2026-12-01' }, nowMs: NOW, config: cfg });
  assert.ok(out2.unavailable.some((u) => u.metric === 'networks'));
});

test('getMetrics defaults to the last 30 days and refuses a bad or over-long range', async () => {
  const db = new FakeFirestore();
  const out = await metrics.getMetricsCore({ db, data: {}, nowMs: NOW, config: cfg });
  assert.equal(out.to, '2026-12-01');
  assert.equal(out.from, '2026-11-02');
  assert.equal(out.days.length, 30);
  await assert.rejects(() => metrics.getMetricsCore({ db, data: { from: '2026-12-05', to: '2026-12-01' }, nowMs: NOW, config: cfg }), (e) => e.message === MSG.badRange);
  await assert.rejects(() => metrics.getMetricsCore({ db, data: { from: '2020-01-01', to: '2026-12-01' }, nowMs: NOW, config: cfg }), (e) => e.message === MSG.rangeTooLong);
});

test('rollup then getMetrics agree end to end', async () => {
  const db = new FakeFirestore();
  seedLead(db, 'a', { firstResponseAt: new Date(NOW + 120e3), status: 'won' });
  seedLead(db, 'b', { source: 'telegram' });
  await metrics.rollupDay({ db, siteId: 'site1', day: DAY, nowMs: NOW, config: cfg });
  const out = await metrics.getMetricsCore({ db, data: { from: DAY, to: DAY }, nowMs: NOW, config: cfg });
  assert.equal(out.totals.leads, 2);
  assert.equal(out.totals.bySource.telegram, 1);
  assert.equal(out.totals.responseAvgSec, 120);
  assert.equal(out.pendingDays.length, 0);
});
