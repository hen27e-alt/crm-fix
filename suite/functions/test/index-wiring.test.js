'use strict';
/**
 * Smoke test for the entrypoint: every function THIS package owns must be exported, and the other
 * engineers' modules must be wired by the CONTRACT.md names whenever their files are present.
 * (This is what caught a relative-path bug: src/optional.js resolves an id against its OWN folder.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-suite';
const index = require('../index');

test('the suite entrypoint exports every function this package owns', () => {
  for (const name of ['submitLead', 'leadForm', 'listLeads', 'updateLead', 'getMetrics', 'registerPush', 'unregisterPush', 'rollupMetrics']) {
    assert.equal(typeof index[name], 'function', `missing export: ${name}`);
  }
});

test('the other engineers\' functions are wired once their module exists', () => {
  const wiring = [
    ['bot.js', ['telegramWebhook', 'whatsappWebhook', 'messengerWebhook', 'listConversations', 'sendMessage', 'takeOver']],
    ['content.js', ['saveContent', 'scheduleContent']],
  ];
  for (const [file, names] of wiring) {
    if (!fs.existsSync(path.join(__dirname, '..', 'src', file))) continue; // not written yet: that is fine
    for (const name of names) assert.equal(typeof index[name], 'function', `${file} exists but ${name} is not wired`);
  }
});
