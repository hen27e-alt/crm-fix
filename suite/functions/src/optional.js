'use strict';
/**
 * The suite is built by three people in parallel. This file lets MY entrypoint (index.js) wire up
 * THEIR modules by the names in CONTRACT.md before those files exist, without crashing the deploy
 * of the half that is ready.
 *
 * Supported shapes for `src/bot.js`, `src/content.js` and `src/channels/*`:
 *   A. the module exports ready v2 handlers under the contract names:
 *        exports.telegramWebhook = onRequest(...)
 *   B. the module exports `build(ctx)` returning a map of the same names:
 *        exports.build = ({ db, config, log }) => ({ telegramWebhook: onRequest(...) })
 * Anything else is ignored and reported once, as a warning, with the names that are missing.
 */
const log = require('./log');

/** require() that returns null when the file is not there yet (and rethrows a real syntax error). */
function optionalRequire(id) {
  try {
    return require(id);
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message || '').includes(id)) return null;
    log.error('optional module failed to load', { module: String(id), errType: e && e.name ? String(e.name) : 'Error' });
    return null;
  }
}

/**
 * Attaches whatever of `names` the module provides onto `target` (normally `exports`).
 * @returns {{ present: string[], missing: string[], loaded: boolean }}
 */
function attach({ target, id, names, ctx }) {
  const mod = optionalRequire(id);
  const present = [];
  if (mod) {
    let map = mod;
    if (typeof mod.build === 'function') {
      try {
        map = { ...mod, ...(mod.build(ctx) || {}) };
      } catch (e) {
        log.error('optional module build() failed', { module: String(id), errType: e && e.name ? String(e.name) : 'Error' });
        map = mod;
      }
    }
    for (const name of names) {
      if (typeof map[name] === 'function') {
        target[name] = map[name];
        present.push(name);
      }
    }
  }
  const missing = names.filter((n) => !present.includes(n));
  if (missing.length) log.warn('suite: functions not wired yet', { module: String(id), missing: missing.join(','), loaded: !!mod });
  return { present, missing, loaded: !!mod };
}

module.exports = { optionalRequire, attach };
