'use strict';
/**
 * index.js must deploy MY functions even while the other two engineers' files do not exist yet.
 * These tests pin that behaviour, and both module shapes src/optional.js promises.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { attach, optionalRequire } = require('../src/optional');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-opt-'));
const write = (name, src) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, src);
  return p;
};

test('a module that does not exist is reported, not thrown', () => {
  assert.equal(optionalRequire(path.join(tmp, 'nope.js')), null);
  const target = {};
  const r = attach({ target, id: path.join(tmp, 'nope.js'), names: ['telegramWebhook'], ctx: {} });
  assert.deepEqual(r, { present: [], missing: ['telegramWebhook'], loaded: false });
  assert.deepEqual(Object.keys(target), []);
});

test('shape A: handlers exported under the contract names are wired', () => {
  const id = write('a.js', 'exports.telegramWebhook = () => "tg"; exports.sendMessage = () => "sm";');
  const target = {};
  const r = attach({ target, id, names: ['telegramWebhook', 'sendMessage', 'takeOver'], ctx: {} });
  assert.deepEqual(r.present, ['telegramWebhook', 'sendMessage']);
  assert.deepEqual(r.missing, ['takeOver']);
  assert.equal(target.telegramWebhook(), 'tg');
});

test('shape B: build(ctx) is called and its map is wired, and it gets the context', () => {
  const id = write('b.js', 'exports.build = (ctx) => ({ saveContent: () => ctx.config.siteId });');
  const target = {};
  const r = attach({ target, id, names: ['saveContent'], ctx: { config: { siteId: 'site1' } } });
  assert.deepEqual(r.present, ['saveContent']);
  assert.equal(target.saveContent(), 'site1');
});

test('a build() that throws does not take the deploy down', () => {
  const id = write('c.js', 'exports.build = () => { throw new Error("boom"); }; exports.saveContent = () => 1;');
  const target = {};
  const r = attach({ target, id, names: ['saveContent'], ctx: {} });
  assert.deepEqual(r.present, ['saveContent'], 'the plain export is still used');
});

test('a non-function export under a contract name is ignored', () => {
  const id = write('d.js', 'exports.takeOver = "not a function";');
  const target = {};
  const r = attach({ target, id, names: ['takeOver'], ctx: {} });
  assert.deepEqual(r.missing, ['takeOver']);
});
