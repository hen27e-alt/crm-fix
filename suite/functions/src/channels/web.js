'use strict';
/**
 * The on-site chat widget's channel (`channel: 'web'` in CONTRACT.md). It is the one channel with no
 * vendor and nothing to verify against: the browser talks to a callable, so App Check and the callable's
 * own validation are the authentication, and there is NO webhook.
 *
 * Delivery is PULL, not push: an outbound message (bot or owner) is written to
 * `conversations/{convId}/messages` and the widget fetches it on its next poll. So `send()` here does
 * not call anyone - it reports `transport: 'pull'` and the engine's own write is the delivery. This is
 * stated because it is the one place where "sent" does not mean "handed to a vendor".
 *
 * Nothing in this file is unverified: there is no third-party API involved.
 */
const { MSG, terminal, cleanText, splitText } = require('./common');

const MAX_TEXT = 4000; // our own limit, to bound a Firestore document

const capabilities = () => ({ freeForm: true, templatesRequired: false, needsApproval: false, maxTextChars: MAX_TEXT, buttons: true, media: ['image'], transport: 'pull' });
const configured = () => true;

/** There is no web webhook. Saying so explicitly keeps the registry uniform. */
const verify = () => ({ ok: false, status: 404, events: [], reason: 'web_has_no_webhook' });

async function send({ to, text, media, buttons }) {
  if (!String(to || '')) throw terminal('web_no_target', MSG.noTarget);
  const body = cleanText(text, MAX_TEXT);
  if (!body && !(Array.isArray(media) && media.length)) throw terminal('web_empty', MSG.emptyText);
  return { ok: true, externalId: '', parts: Math.max(1, splitText(body, MAX_TEXT).length), transport: 'pull', buttons: Array.isArray(buttons) ? buttons.slice(0, 8) : [] };
}

const ack = async () => ({ ok: true });

module.exports = { channel: 'web', label: 'צ׳אט באתר', capabilities, configured, verify, send, ack, _internals: { MAX_TEXT } };
