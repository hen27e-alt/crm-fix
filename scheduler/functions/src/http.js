'use strict';
/**
 * The ONE place that talks to the outside world. Every provider adapter gets this object injected,
 * so a unit test can replace it entirely and no test ever reaches a real social network.
 *
 * Error policy: a network/timeout/5xx/429 becomes a RETRYABLE PublishError, everything else is decided
 * by the adapter (it knows which of the network's own error codes are permanent).
 */
const { PublishError, PUB } = require('./errors');

const DEFAULT_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 180000;

function createHttp(opts = {}) {
  const fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));

  async function raw(method, url, { headers = {}, body, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    let res;
    try {
      res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    } catch (e) {
      throw new PublishError(e && e.name === 'TimeoutError' ? 'timeout' : 'network', PUB.transient, true);
    }
    let text = '';
    try {
      text = await res.text();
    } catch (_) {
      /* empty body */
    }
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch (_) {
        /* not JSON (e.g. an upload response with no body) */
      }
    }
    const getHeader = (name) => {
      if (!res.headers) return '';
      if (typeof res.headers.get === 'function') return res.headers.get(name) || '';
      return res.headers[name] || res.headers[String(name).toLowerCase()] || '';
    };
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text: text.slice(0, 2000), header: getHeader };
  }

  /** Throws a retryable error for the HTTP statuses that are always worth retrying. */
  function assertRetryableOnly(r, code) {
    if (r.status === 429) throw new PublishError(code + '_rate', PUB.rateLimited, true);
    if (r.status >= 500) throw new PublishError(code + '_5xx', PUB.transient, true);
  }

  const json = (method, url, o = {}) =>
    raw(method, url, { ...o, headers: { Accept: 'application/json', ...(o.body !== undefined && !o.headers?.['Content-Type'] ? { 'Content-Type': 'application/json' } : {}), ...(o.headers || {}) } });

  return { raw, json, assertRetryableOnly, UPLOAD_TIMEOUT_MS, DEFAULT_TIMEOUT_MS };
}

module.exports = { createHttp, DEFAULT_TIMEOUT_MS, UPLOAD_TIMEOUT_MS };
