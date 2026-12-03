'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeConfig, DEFAULTS, loadConfig } = require('../src/config');

test('an empty config gives the safe defaults', () => {
  const c = normalizeConfig(null);
  assert.equal(c.region, 'europe-west1');
  assert.equal(c.enforceAppCheck, false);
  assert.equal(c.ownerUid, '');
  assert.equal(c.metrics.networkMetrics, false, 'network metrics are OFF until someone can really pull them');
  assert.equal(c.lead.perIpPerHour, DEFAULTS.lead.perIpPerHour);
});

test('nonsense values fall back instead of being trusted', () => {
  const c = normalizeConfig({ region: 'Europe West 1!', siteId: '../x', ownerUid: 'a/b', lead: { perIpPerHour: 0, maxFields: 999 }, metrics: { maxRangeDays: 1 } });
  assert.equal(c.region, 'europe-west1');
  assert.equal(c.siteId, 'main');
  assert.equal(c.ownerUid, '');
  assert.equal(c.lead.perIpPerHour, 5);
  assert.equal(c.lead.maxFields, 12);
  assert.equal(c.metrics.maxRangeDays, 180);
});

test('allowedOrigins keeps only real https origins, capped', () => {
  const c = normalizeConfig({ allowedOrigins: ['https://a.example', 'http://b.example', 'javascript:x', 5, 'https://c.example'] });
  assert.deepEqual(c.allowedOrigins, ['https://a.example', 'https://c.example']);
});

test('enforceAppCheck is only true for a literal true', () => {
  assert.equal(normalizeConfig({ enforceAppCheck: 'true' }).enforceAppCheck, false);
  assert.equal(normalizeConfig({ enforceAppCheck: true }).enforceAppCheck, true);
});

test('the shipped suite.config.json parses and is frozen', () => {
  const c = loadConfig(true);
  assert.equal(c.region, 'europe-west1');
  assert.ok(Object.isFrozen(c));
  assert.throws(() => {
    'use strict';
    c.region = 'us-central1';
  });
});
