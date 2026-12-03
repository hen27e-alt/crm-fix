'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, leadInput, recordingLog } = require('./helpers/fixtures');
const leads = require('../src/leads');
const { MSG, DROP, LeadError } = require('../src/errors');

const NOW = Date.parse('2026-12-01T10:00:00Z');
const cfg = config();

const submit = (db, data, over = {}) =>
  leads.submitLeadCore({ db, data, ip: '203.0.113.7', nowMs: NOW, config: cfg, hashSalt: 'pepper', ...over });

/* ----------------------------- normalisation ----------------------------- */

test('normalizePhone: Israeli and international forms, junk refused', () => {
  assert.equal(leads.normalizePhone('052-123-4567'), '+972521234567');
  assert.equal(leads.normalizePhone('  0521234567 '), '+972521234567');
  assert.equal(leads.normalizePhone('+972 52 123 4567'), '+972521234567');
  assert.equal(leads.normalizePhone('00972521234567'), '+972521234567');
  assert.equal(leads.normalizePhone('(03) 9876543'), '+97239876543');
  assert.equal(leads.normalizePhone('12345'), '');
  assert.equal(leads.normalizePhone('call me maybe'), '');
  assert.equal(leads.normalizePhone('+1'.padEnd(30, '9')), '');
});

test('normalizeEmail: lower-cased, shape checked, junk refused', () => {
  assert.equal(leads.normalizeEmail('  Dana@Example.COM '), 'dana@example.com');
  assert.equal(leads.normalizeEmail('a@b'), '');
  assert.equal(leads.normalizeEmail('a..b@example.com'), '');
  assert.equal(leads.normalizeEmail('dana@example'), '');
  assert.equal(leads.normalizeEmail('x'.repeat(300) + '@example.com'), '');
  assert.equal(leads.normalizeEmail('dana@exa mple.com'), '');
});

test('normalizePageUrl keeps origin+path+UTM and drops the fragment and other query junk', () => {
  assert.equal(
    leads.normalizePageUrl('https://example.co.il/prices?utm_source=google&secret=abc#top'),
    'https://example.co.il/prices?utm_source=google'
  );
  assert.equal(leads.normalizePageUrl('javascript:alert(1)'), '');
  assert.equal(leads.normalizePageUrl('not a url'), '');
});

test('UTM is taken from the object and, failing that, from the page URL', () => {
  const v = leads.normalizeLeadInput(leadInput({ utm: { utm_campaign: 'winter', bogus: 'x' } }), cfg);
  assert.deepEqual(v.utm, { utm_campaign: 'winter', utm_source: 'google', utm_medium: 'cpc' });
  assert.equal(v.pageUrl, 'https://example.co.il/prices?utm_source=google&utm_medium=cpc');
});

test('control characters and bidi overrides are stripped from every text field', () => {
  const v = leads.normalizeLeadInput(leadInput({ name: 'דנה‮\u0007 לוי', message: 'שלום\u0000‏ עולם' }), cfg);
  assert.equal(v.name, 'דנה לוי');
  assert.equal(v.message, 'שלום עולם');
});

/* ------------------------------- validation ------------------------------- */

const expectDrop = (fn, drop, message) => {
  try {
    fn();
    assert.fail('expected a LeadError');
  } catch (e) {
    assert.ok(e instanceof LeadError, `not a LeadError: ${e}`);
    assert.equal(e.drop, drop);
    if (message) assert.equal(e.hebrew, message);
  }
};

test('a lead with no phone and no email is refused, in Hebrew', () => {
  expectDrop(() => leads.normalizeLeadInput(leadInput({ phone: '', email: '' }), cfg), DROP.invalid, MSG.needContact);
});

test('a malformed email or phone is refused with its own message', () => {
  expectDrop(() => leads.normalizeLeadInput(leadInput({ email: 'nope@' }), cfg), DROP.invalid, MSG.badEmail);
  expectDrop(() => leads.normalizeLeadInput(leadInput({ phone: '123', email: '' }), cfg), DROP.invalid, MSG.badPhone);
});

test('a one-character name is refused; no name at all is fine when there is a phone', () => {
  expectDrop(() => leads.normalizeLeadInput(leadInput({ name: 'ד' }), cfg), DROP.invalid, MSG.badName);
  assert.equal(leads.normalizeLeadInput(leadInput({ name: '' }), cfg).name, '');
});

test('length caps: message, a single field, and the number of fields', () => {
  expectDrop(() => leads.normalizeLeadInput(leadInput({ message: 'א'.repeat(2001) }), cfg), DROP.invalid, MSG.messageTooLong);
  const many = {};
  for (let i = 0; i < 13; i++) many['f' + i] = 'x';
  expectDrop(() => leads.normalizeLeadInput(leadInput({ fields: many }), cfg), DROP.invalid, MSG.tooManyFields);
  expectDrop(() => leads.normalizeLeadInput(leadInput({ fields: { note: 'x'.repeat(500) } }), cfg), DROP.invalid, MSG.tooLong);
  // a long-but-sane field is simply truncated to the cap
  assert.equal(leads.normalizeLeadInput(leadInput({ fields: { note: 'מילה '.repeat(40) } }), cfg).fields.note.length, 120);
});

test('field keys that are not plain identifiers are dropped, not stored', () => {
  const v = leads.normalizeLeadInput(leadInput({ fields: { 'bad key!': 'x', ok_1: 'כן', __proto__: 'x' } }), cfg);
  assert.deepEqual(Object.keys(v.fields), ['ok_1']);
});

test('source and siteId fall back to safe values instead of trusting the form', () => {
  const v = leads.normalizeLeadInput(leadInput({ source: 'admin', siteId: '../../etc' }), cfg);
  assert.equal(v.source, 'form');
  assert.equal(v.siteId, 'site1');
});

/* --------------------------- honeypot and spam --------------------------- */

test('every honeypot field drops the submission', () => {
  for (const hp of leads.HONEYPOT_FIELDS) {
    expectDrop(() => leads.normalizeLeadInput(leadInput({ [hp]: 'http://bot.example' }), cfg), DROP.honeypot, MSG.leadRejected);
  }
});

test('spamCheck: obvious spam caught, a normal message with one link is not', () => {
  assert.equal(leads.spamCheck({ message: 'אשמח להצעת מחיר, האתר שלי https://example.co.il' }).spam, false);
  assert.equal(leads.spamCheck({ message: 'buy http://a.com http://b.com http://c.com' }).spam, true);
  assert.ok(leads.spamCheck({ message: 'we offer seo services and backlinks' }).signals.includes('blockword'));
  assert.ok(leads.spamCheck({ name: 'www.cheap.ru', message: 'hi' }).signals.includes('link_in_name'));
  assert.ok(leads.spamCheck({ message: '<a href="x">click</a>' }).signals.includes('markup'));
  assert.ok(leads.spamCheck({ message: 'a'.repeat(40) }).signals.includes('char_run'));
  assert.ok(leads.spamCheck({ message: 'x1y2'.repeat(40) }).signals.includes('no_spaces'));
  assert.ok(leads.spamCheck({ message: 'hi', fields: { note: 'קידום אתרים בזול' } }).signals.includes('blockword'));
});

test('spam is refused at the gate', () => {
  expectDrop(() => leads.normalizeLeadInput(leadInput({ message: 'cheap viagra now' }), cfg), DROP.spam, MSG.leadRejected);
});

/* ------------------------------- the write ------------------------------- */

test('a good lead is written with the contract fields, and the raw IP is NOT stored', async () => {
  const db = new FakeFirestore();
  const out = await submit(db, leadInput());
  assert.equal(out.created, true);
  assert.equal(out.duplicate, false);
  const path = db.list('leads/')[0];
  const doc = db.read(path);
  assert.equal(doc.siteId, 'site1');
  assert.equal(doc.source, 'form');
  assert.equal(doc.status, 'new');
  assert.equal(doc.phone, '+972521234567');
  assert.equal(doc.email, 'dana@example.com');
  assert.equal(doc.firstResponseAt, null);
  assert.equal(doc.dayKey, '2026-12-01');
  assert.deepEqual(doc.utm, { utm_source: 'google', utm_medium: 'cpc' });
  const raw = JSON.stringify(doc);
  assert.ok(!raw.includes('203.0.113.7'), 'the raw IP must never be stored');
  assert.equal(typeof doc.ipHash, 'string');
  assert.equal(doc.ipHash.length, 32);
});

test('the lead log line carries no name, phone, email or message', async () => {
  const db = new FakeFirestore();
  const log = recordingLog();
  await submit(db, leadInput(), { log });
  const dump = JSON.stringify(log.entries);
  for (const pii of ['דנה', '0521234567', '+972521234567', 'dana@example.com', 'הצעת מחיר', '203.0.113.7']) {
    assert.ok(!dump.includes(pii), `PII leaked into the log: ${pii}`);
  }
  assert.ok(dump.includes('lead accepted'));
});

test('a new lead triggers the push hook once, and a failing push does not fail the lead', async () => {
  const db = new FakeFirestore();
  const seen = [];
  const out = await submit(db, leadInput(), { onCreated: async (x) => seen.push(x) });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { leadId: out.leadId, siteId: 'site1', source: 'form' });

  const db2 = new FakeFirestore();
  const log = recordingLog();
  const out2 = await submit(db2, leadInput(), { onCreated: async () => { throw new Error('fcm down'); }, log });
  assert.equal(out2.created, true);
  assert.ok(log.entries.some((e) => e.message === 'lead notify failed'));
});

/* ------------------------------- rate limits ------------------------------ */

test('per-IP hourly limit: the 6th submission from one IP is refused', async () => {
  const db = new FakeFirestore();
  for (let i = 0; i < 5; i++) {
    await submit(db, leadInput({ phone: '05212345' + (60 + i) }), { nowMs: NOW + i * 1000 });
  }
  await assert.rejects(
    () => submit(db, leadInput({ phone: '0521234599' }), { nowMs: NOW + 9000 }),
    (e) => e instanceof LeadError && e.drop === DROP.rateIp && e.hebrew === MSG.rateLimited && e.httpStatus === 429
  );
  assert.equal(db.list('leads/').length, 5);
});

test('a different IP is unaffected, and the next hour resets', async () => {
  const db = new FakeFirestore();
  for (let i = 0; i < 5; i++) await submit(db, leadInput({ phone: '05212345' + (60 + i) }));
  await assert.doesNotReject(() => submit(db, leadInput({ phone: '0521234571' }), { ip: '198.51.100.9' }));
  await assert.doesNotReject(() => submit(db, leadInput({ phone: '0521234572' }), { nowMs: NOW + 3600e3 }));
});

test('the per-site limit stops a distributed flood that each IP alone would pass', async () => {
  const db = new FakeFirestore();
  const cfgSmall = config({ lead: { perSitePerHour: 3, perIpPerHour: 100, perIpPerDay: 1000, perSitePerDay: 1000 } });
  for (let i = 0; i < 3; i++) {
    await leads.submitLeadCore({ db, data: leadInput({ phone: '05212345' + (60 + i) }), ip: '10.0.0.' + i, nowMs: NOW, config: cfgSmall, hashSalt: 'pepper' });
  }
  await assert.rejects(
    () => leads.submitLeadCore({ db, data: leadInput({ phone: '0521234599' }), ip: '10.0.0.99', nowMs: NOW, config: cfgSmall, hashSalt: 'pepper' }),
    (e) => e.drop === DROP.rateSite
  );
});

test('a refused submission still counts, so a retry loop cannot grind past the limit', async () => {
  const db = new FakeFirestore();
  for (let i = 0; i < 3; i++) await submit(db, leadInput({ phone: '052123456' + i }));
  // three duplicates of the first person: no new lead, but the counter keeps moving
  for (let i = 0; i < 2; i++) await submit(db, leadInput({ phone: '0521234560' }));
  await assert.rejects(() => submit(db, leadInput({ phone: '0521234599' })), (e) => e.drop === DROP.rateIp);
});

/* --------------------------------- dedupe -------------------------------- */

test('the same person inside the window gives one lead, counted as a resubmit', async () => {
  const db = new FakeFirestore();
  const a = await submit(db, leadInput());
  const b = await submit(db, leadInput({ message: 'שכחתי לציין שזה דחוף' }), { nowMs: NOW + 60e3 });
  assert.equal(b.leadId, a.leadId);
  assert.equal(b.duplicate, true);
  assert.equal(b.created, false);
  assert.equal(db.list('leads/').length, 1);
  assert.equal(db.read(`leads/${a.leadId}`).resubmits, 1);
});

test('the same person after the window is a new lead', async () => {
  const db = new FakeFirestore();
  const a = await submit(db, leadInput());
  const b = await submit(db, leadInput(), { nowMs: NOW + 31 * 60e3 });
  assert.notEqual(b.leadId, a.leadId);
  assert.equal(b.created, true);
  assert.equal(db.list('leads/').length, 2);
});

test('dedupe is per site and per identity, and the hash is salted (not reversible)', async () => {
  const db = new FakeFirestore();
  await submit(db, leadInput());
  await submit(db, leadInput({ siteId: 'site2' }), { config: config({ siteId: 'site2' }) });
  await submit(db, leadInput({ phone: '0521111111' }));
  assert.equal(db.list('leads/').length, 3);
  const dedupeDocs = db.list('leadDedupe/');
  assert.equal(dedupeDocs.length, 3);
  for (const p of dedupeDocs) assert.ok(!p.includes('972521234567'), 'the dedupe key must not contain the phone number');
});

test('two simultaneous submissions of the same person create exactly one lead', async () => {
  const db = new FakeFirestore();
  const results = await Promise.allSettled([submit(db, leadInput()), submit(db, leadInput())]);
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  assert.equal(ok.length, 2);
  assert.equal(db.list('leads/').length, 1, 'the transaction must serialise the two writes');
  assert.equal(ok.filter((r) => r.created).length, 1);
});

/* ------------------------------ the owner side ---------------------------- */

test('listLeads filters by site, status and source and returns newest first', async () => {
  const db = new FakeFirestore();
  const mk = (id, over) => db.seed(`leads/${id}`, { siteId: 'site1', source: 'form', status: 'new', createdAt: new Date(NOW), name: 'x', ...over });
  mk('l1', { createdAt: new Date(NOW - 3000) });
  mk('l2', { status: 'won', createdAt: new Date(NOW - 2000) });
  mk('l3', { source: 'whatsapp', createdAt: new Date(NOW - 1000) });
  mk('l4', { siteId: 'other' });
  const all = await leads.listLeadsCore({ db, data: {}, config: cfg });
  assert.deepEqual(all.leads.map((l) => l.leadId), ['l3', 'l2', 'l1']);
  const won = await leads.listLeadsCore({ db, data: { status: 'won' }, config: cfg });
  assert.deepEqual(won.leads.map((l) => l.leadId), ['l2']);
  const wa = await leads.listLeadsCore({ db, data: { source: 'whatsapp' }, config: cfg });
  assert.deepEqual(wa.leads.map((l) => l.leadId), ['l3']);
  const bogus = await leads.listLeadsCore({ db, data: { status: 'nope', limit: 999 }, config: cfg });
  assert.equal(bogus.leads.length, 3, 'an unknown status is ignored, not trusted');
});

test('listLeads never hands the panel the ipHash or the dedupe helpers', async () => {
  const db = new FakeFirestore();
  await submit(db, leadInput());
  const { leads: rows } = await leads.listLeadsCore({ db, data: {}, config: cfg });
  assert.equal(rows.length, 1);
  assert.ok(!('ipHash' in rows[0]));
  assert.ok(!('dayKey' in rows[0]));
  assert.equal(typeof rows[0].createdAt, 'number');
});

test('updateLead: status, note, and the first touch stamps the response time', async () => {
  const db = new FakeFirestore();
  const { leadId } = await submit(db, leadInput());
  const r1 = await leads.updateLeadCore({ db, data: { leadId, status: 'open' }, nowMs: NOW + 120e3, config: cfg });
  assert.equal(r1.status, 'open');
  let doc = db.read(`leads/${leadId}`);
  assert.equal(doc.firstResponseAt.getTime(), NOW + 120e3);
  // a later change must not move the first response time
  await leads.updateLeadCore({ db, data: { leadId, status: 'won', assignedNote: 'סגרנו' }, nowMs: NOW + 600e3, config: cfg });
  doc = db.read(`leads/${leadId}`);
  assert.equal(doc.firstResponseAt.getTime(), NOW + 120e3);
  assert.equal(doc.status, 'won');
  assert.equal(doc.assignedNote, 'סגרנו');
});

test('updateLead: a note alone also counts as a response; status "new" alone does not', async () => {
  const db = new FakeFirestore();
  const a = await submit(db, leadInput());
  await leads.updateLeadCore({ db, data: { leadId: a.leadId, assignedNote: 'התקשרתי, אין מענה' }, nowMs: NOW + 60e3, config: cfg });
  assert.ok(db.read(`leads/${a.leadId}`).firstResponseAt);

  const b = await submit(db, leadInput({ phone: '0529999999' }), { nowMs: NOW + 1000 });
  await leads.updateLeadCore({ db, data: { leadId: b.leadId, status: 'new' }, nowMs: NOW + 60e3, config: cfg });
  assert.equal(db.read(`leads/${b.leadId}`).firstResponseAt, null);
});

test('updateLead refuses an unknown status, an over-long note, nothing to do, and a missing lead', async () => {
  const db = new FakeFirestore();
  const { leadId } = await submit(db, leadInput());
  const bad = (data, msg) => assert.rejects(() => leads.updateLeadCore({ db, data, config: cfg }), (e) => e instanceof LeadError && e.hebrew === msg);
  await bad({ leadId, status: 'deleted' }, MSG.badStatus);
  await bad({ leadId, assignedNote: 'x'.repeat(4001) }, MSG.noteTooLong);
  await bad({ leadId }, MSG.badRequest);
  await bad({ leadId: 'nope', status: 'open' }, MSG.leadNotFound);
  await bad({ leadId: '../../x', status: 'open' }, MSG.badRequest);
});
