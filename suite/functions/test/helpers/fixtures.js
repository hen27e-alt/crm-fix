'use strict';
/** Shared fixtures for the suite's unit tests. Nothing here touches the network or a real project. */
const { normalizeConfig } = require('../../src/config');

const config = (over = {}) =>
  normalizeConfig({
    siteId: 'site1',
    ownerUid: 'owner1',
    timeZone: 'Asia/Jerusalem',
    siteUrl: 'https://example.co.il',
    ...over,
  });

/** A valid submission from the widget. */
const leadInput = (over = {}) => ({
  source: 'form',
  siteId: 'site1',
  name: 'דנה לוי',
  phone: '052-123-4567',
  email: 'dana@example.com',
  message: 'אשמח לקבל הצעת מחיר לטיפול.',
  pageUrl: 'https://example.co.il/prices?utm_source=google&utm_medium=cpc#top',
  ...over,
});

/** A logger that records instead of printing, so a test can assert that no PII was logged. */
function recordingLog() {
  const entries = [];
  const mk = (severity) => (message, fields) => entries.push({ severity, message, fields: fields || {} });
  return { entries, info: mk('INFO'), warn: mk('WARNING'), error: mk('ERROR'), alertReview: mk('ERROR') };
}

/** A fake FCM that records what it was asked to send and replays scripted per-token results. */
function fakeMessaging(script = []) {
  const calls = [];
  return {
    calls,
    async sendEachForMulticast(msg) {
      calls.push(msg);
      const plan = script[calls.length - 1];
      const responses = msg.tokens.map((t, i) => {
        const r = plan && plan[i];
        if (r === undefined || r === true) return { success: true };
        return { success: false, error: { code: r } };
      });
      return { responses, successCount: responses.filter((r) => r.success).length, failureCount: responses.filter((r) => !r.success).length };
    },
  };
}

module.exports = { config, leadInput, recordingLog, fakeMessaging };
