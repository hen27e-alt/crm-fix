'use strict';
/**
 * Test doubles. NOTHING in the test suite may reach a real social network: every adapter gets its HTTP
 * layer from `fakeHttp`, which only answers the routes a test declares and throws on anything else.
 */
const { createHttp } = require('../../src/http');
const { createCipher } = require('../../src/crypto');
const { normalizeConfig } = require('../../src/config');

const config = normalizeConfig({
  appId: 'test',
  region: 'europe-west1',
  siteUrl: 'https://crm.example',
  maxPostsPerRun: 10,
  maxTargetsPerPost: 8,
  maxTextChars: 4000,
  leaseSeconds: 540,
  maxAttemptsPerTarget: 3,
  signedUrlMinutes: 120,
});

/** A 32-byte key, deterministic so a test can prove a rotation works. */
const KEY_A = Buffer.alloc(32, 0xa1).toString('base64');
const KEY_B = Buffer.alloc(32, 0xb2).toString('base64');
const cipherWith = (primary = KEY_A, old = '') => createCipher(() => ({ primary, old }));

/**
 * @param {Array<{method?:string, url:RegExp|string, reply:object|function}>} routes
 *   reply: {status?, json?, text?, headers?} or (req) => that
 */
function fakeHttp(routes = []) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url, headers: opts.headers || {}, body: opts.body });
    const route = routes.find((r) => (!r.method || r.method.toUpperCase() === method) && (typeof r.url === 'string' ? String(url).includes(r.url) : r.url.test(String(url))));
    if (!route) throw Object.assign(new Error(`fakeHttp: no route for ${method} ${url}`), { name: 'NoRouteError' });
    const rep = typeof route.reply === 'function' ? await route.reply({ method, url, opts, calls }) : route.reply;
    if (rep && rep.throw) throw Object.assign(new Error(rep.throw), { name: rep.throw === 'timeout' ? 'TimeoutError' : 'TypeError' });
    const headers = rep && rep.headers ? rep.headers : {};
    const text = rep && rep.text !== undefined ? rep.text : rep && rep.json !== undefined ? JSON.stringify(rep.json) : '';
    return {
      status: rep && rep.status !== undefined ? rep.status : 200,
      headers: { get: (n) => headers[String(n).toLowerCase()] || headers[n] || '' },
      text: async () => text,
    };
  };
  const http = createHttp({ fetchImpl });
  return { http, calls, fetchImpl, used: (re) => calls.filter((c) => re.test(String(c.url))) };
}

/** In-memory Storage: path -> {size, contentType, bytes}. */
function fakeFileStore(files = {}) {
  const store = new Map(Object.entries(files));
  return {
    store,
    put(path, { size = 1000, contentType = 'image/jpeg', bytes = null } = {}) {
      store.set(path, { size, contentType, bytes: bytes || Buffer.alloc(Math.min(size, 1024), 7) });
      return path;
    },
    async metadata(path) {
      const f = store.get(path);
      return f ? { size: f.size, contentType: f.contentType } : null;
    },
    async signedUrl(path, expiresAtMs) {
      if (!store.has(path)) throw new Error('no such file');
      return `https://storage.example/${encodeURIComponent(path)}?exp=${expiresAtMs}&sig=test`;
    },
    async download(path) {
      const f = store.get(path);
      if (!f) throw new Error('no such file');
      return f.bytes;
    },
  };
}

const sleep = async () => {}; // tests never really wait

/** Seeds an active account plus its encrypted secret, the way upsertAccount would. */
async function seedAccount({ db, cipher, uid = 'owner', network, externalId = '1234', displayName = 'acc', accessToken = 'ACCESS-TOKEN', refreshToken = null, expiresAt = null, now = Date.now(), extra = {} }) {
  const { upsertAccount } = require('../../src/accounts');
  const r = await upsertAccount({ db, cipher, uid, network, externalId, displayName, tokens: { accessToken, refreshToken, expiresAt }, scopes: ['x'], extra, now });
  return r.accountId;
}

module.exports = { config, KEY_A, KEY_B, cipherWith, fakeHttp, fakeFileStore, sleep, seedAccount };
