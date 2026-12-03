'use strict';
/**
 * Channel registry. Every adapter exposes the SAME interface (CONTRACT.md, "ממשק ערוץ אחד"):
 *
 *   channel         'telegram' | 'whatsapp' | 'messenger' | 'web'
 *   label           name for the UI
 *   capabilities()  -> {freeForm, templatesRequired, needsApproval, maxTextChars, buttons, media,
 *                       windowMs?, transport?}
 *   configured(ctx) -> boolean: are the secrets this channel needs present?
 *   verify(req,ctx) -> {ok, status, events[], challenge?, reason?}
 *                      ok:false means "do not process" and `status` is what the webhook must answer.
 *                      Meta's GET handshake returns ok:true with a `challenge` and no events.
 *   send(msg,ctx)   -> {ok, externalId, parts, mode?} ; throws ChannelError(code, hebrew, retryable)
 *   ack(event,ctx)  -> best-effort "I got it" (Telegram's answerCallbackQuery); never throws
 *
 *   msg: {to, text, media?:[{kind:'image'|'video', url}], buttons?:[{label, value}],
 *         lastInboundAt?:number, template?:{name, language?, components?}}
 *   ctx: {http, secrets?, site?, now?}  - everything injectable, so no test reaches a real API.
 *
 * Approval status, in one place (CONTRACT.md principle 4):
 *   telegram  works on day one, no approval.
 *   whatsapp  needsApproval - WhatsApp Business account, verified number and approved templates.
 *   messenger needsApproval - a page plus `pages_messaging` through Meta App Review.
 *   web       no vendor, pull delivery.
 */
const common = require('./common');
const telegram = require('./telegram');
const whatsapp = require('./whatsapp');
const messenger = require('./messenger');
const web = require('./web');

const ALL = Object.freeze({ telegram, whatsapp, messenger, web });
const CHANNELS = Object.freeze(Object.keys(ALL));

const get = (channel) => ALL[channel] || null;

/** What the owner's panel shows per channel: is it on, and if not, what is missing. */
function status(ctx = {}) {
  return CHANNELS.map((name) => {
    const a = ALL[name];
    const caps = a.capabilities();
    return { channel: name, label: a.label, configured: a.configured(ctx), needsApproval: caps.needsApproval === true, templatesRequired: caps.templatesRequired === true, freeForm: caps.freeForm === true };
  });
}

module.exports = {
  ALL,
  CHANNELS,
  get,
  status,
  telegram,
  whatsapp,
  messenger,
  web,
  // shared internals, re-exported so bot.js / webhooks.js have one import
  common,
  MSG: common.MSG,
  ChannelError: common.ChannelError,
  createHttp: common.createHttp,
  secretHandles: common.secretHandles,
  SECRET_NAMES: common.SECRET_NAMES,
};
