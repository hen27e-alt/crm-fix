/**
 * lead-form.js — the public lead form a site embeds.
 *
 *   <div id="lead-form"></div>
 *   <script type="module">
 *     import { mountLeadForm } from '/suite/web/widgets/lead-form.js';
 *     mountLeadForm({
 *       mount: document.querySelector('#lead-form'),
 *       endpoint: 'https://europe-west1-PROJECT_ID.cloudfunctions.net/leadForm',
 *       siteId: 'main',
 *     });
 *   </script>
 *
 * Hebrew, RTL, mobile-first, `.sui-lf-` prefixed, light and dark. It posts JSON to the `leadForm`
 * endpoint (or, with `submit`, through the `submitLead` callable), and:
 *   * carries a HONEYPOT field that is hidden from people and left empty by them;
 *   * captures the page URL and the UTM parameters that are in the address bar;
 *   * validates on the client for a fast answer — the server validates again, and the server decides;
 *   * never shows a technical error: the server's Hebrew message is what the visitor reads.
 *
 * A plain <form> that posts straight to the endpoint also works (SETUP.md §11), which is why the
 * endpoint accepts application/x-www-form-urlencoded as well.
 */
const LF_CSS = `
.sui-lf{--lf-accent:#2f6f5e;--lf-bg:#fff;--lf-ink:#1c1b1f;--lf-muted:#5d5963;--lf-line:#dedbe2;--lf-surface:#f6f5f7;
  --lf-bad:#b3261e;--lf-bad-bg:rgba(179,38,30,.09);--lf-ok:#17653a;--lf-ok-bg:rgba(23,101,58,.1);--lf-on-accent:#fff;
  direction:rtl;font-family:var(--lf-font,system-ui,-apple-system,"Segoe UI","Heebo","Assistant",Arial,sans-serif);
  font-size:16px;line-height:1.5;color:var(--lf-ink);text-align:start;max-width:520px;margin-inline:auto}
@media (prefers-color-scheme:dark){.sui-lf:not([data-theme="light"]){--lf-bg:#17161a;--lf-ink:#f3f1f6;--lf-muted:#b6b1be;--lf-line:#3b3843;--lf-surface:#222026;--lf-accent:#5aab96;--lf-on-accent:#07211b;--lf-bad:#ff9a90;--lf-bad-bg:rgba(255,154,144,.14);--lf-ok:#86d9a2;--lf-ok-bg:rgba(134,217,162,.14);color-scheme:dark}}
.sui-lf[data-theme="dark"]{--lf-bg:#17161a;--lf-ink:#f3f1f6;--lf-muted:#b6b1be;--lf-line:#3b3843;--lf-surface:#222026;--lf-accent:#5aab96;--lf-on-accent:#07211b;--lf-bad:#ff9a90;--lf-bad-bg:rgba(255,154,144,.14);--lf-ok:#86d9a2;--lf-ok-bg:rgba(134,217,162,.14);color-scheme:dark}
.sui-lf *,.sui-lf *::before,.sui-lf *::after{box-sizing:border-box}
.sui-lf :focus-visible{outline:3px solid var(--lf-accent);outline-offset:2px;border-radius:6px}
.sui-lf-form{display:flex;flex-direction:column;gap:12px;background:var(--lf-bg);border:1px solid var(--lf-line);
  border-radius:16px;padding:16px}
.sui-lf-title{margin:0;font-size:1.2rem;font-weight:800}
.sui-lf-lead{margin:0;color:var(--lf-muted);font-size:.9375rem}
.sui-lf-field{display:flex;flex-direction:column;gap:6px}
.sui-lf-label{font-weight:600;font-size:.9375rem}
.sui-lf-label span{color:var(--lf-muted);font-weight:400}
.sui-lf-input,.sui-lf-area{width:100%;min-height:48px;padding:10px 12px;border:1px solid var(--lf-line);border-radius:12px;
  background:var(--lf-bg);color:var(--lf-ink);font:inherit}
.sui-lf-area{min-height:96px;resize:vertical}
.sui-lf-input[aria-invalid="true"],.sui-lf-area[aria-invalid="true"]{border-color:var(--lf-bad);background:var(--lf-bad-bg)}
.sui-lf-err{color:var(--lf-bad);font-size:.875rem;min-height:0}
.sui-lf-btn{min-height:48px;padding:0 20px;border:0;border-radius:12px;background:var(--lf-accent);color:var(--lf-on-accent);
  font:inherit;font-weight:700;cursor:pointer}
.sui-lf-btn[disabled]{opacity:.55;cursor:not-allowed}
.sui-lf-note{padding:12px 14px;border-radius:12px;font-size:.9375rem;background:var(--lf-surface);border:1px solid var(--lf-line)}
.sui-lf-note[data-kind="ok"]{background:var(--lf-ok-bg);color:var(--lf-ok);border-color:color-mix(in srgb,var(--lf-ok) 35%,transparent)}
.sui-lf-note[data-kind="bad"]{background:var(--lf-bad-bg);color:var(--lf-bad);border-color:color-mix(in srgb,var(--lf-bad) 35%,transparent)}
.sui-lf-hp{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0;margin:-1px}
.sui-lf-small{color:var(--lf-muted);font-size:.8125rem;margin:0}
.sui-lf-ltr{direction:ltr;text-align:left}
`;

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'ref'];
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Mirrors the server's shape checks, so the visitor gets an answer without a round trip. */
export function validateClient({ name, phone, email, message }) {
  const errors = {};
  const hasPhone = String(phone || '').trim().length > 0;
  const hasEmail = String(email || '').trim().length > 0;
  if (name && String(name).trim().length < 2) errors.name = 'השם קצר מדי.';
  if (hasPhone && String(phone).replace(/[^\d]/g, '').length < 9) errors.phone = 'מספר הטלפון אינו תקין.';
  if (hasEmail && !/^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/.test(String(email).trim())) errors.email = 'כתובת האימייל אינה תקינה.';
  if (!hasPhone && !hasEmail) errors.phone = 'צריך להשאיר טלפון או אימייל כדי שנוכל לחזור אליכם.';
  if (String(message || '').length > 2000) errors.message = 'ההודעה ארוכה מהמותר (2000 תווים).';
  return { ok: Object.keys(errors).length === 0, errors };
}

/** UTM parameters that are in the address bar right now. */
export function utmFromLocation(search = (typeof location !== 'undefined' ? location.search : '')) {
  const sp = new URLSearchParams(search || '');
  const out = {};
  for (const k of UTM_KEYS) {
    const v = sp.get(k);
    if (v) out[k] = String(v).slice(0, 80);
  }
  return out;
}

export function mountLeadForm(opts = {}) {
  const {
    mount,
    endpoint = '',
    siteId = 'main',
    source = 'form',
    title = 'השאירו פרטים ונחזור אליכם',
    lead = 'נענה בהקדם. הפרטים נשמרים אצלנו בלבד.',
    buttonLabel = 'שליחה',
    successText = 'תודה! הפנייה נשלחה ונחזור אליכם בהקדם.',
    requireMessage = false,
    theme = '',
    appCheckToken = null,
    submit = null,
    onSuccess = null,
    nextPath = '',
  } = opts;
  if (!mount) throw new Error('mountLeadForm: mount חסר');
  if (!endpoint && !submit) throw new Error('mountLeadForm: endpoint או submit חסר');

  const root = document.createElement('div');
  root.className = 'sui-lf';
  if (theme) root.dataset.theme = theme;
  const style = document.createElement('style');
  style.textContent = LF_CSS;
  root.appendChild(style);
  const box = document.createElement('div');
  root.appendChild(box);
  mount.appendChild(root);

  const id = 'lf' + Math.random().toString(36).slice(2, 8);
  let busy = false;
  let done = false;
  let note = null;

  const field = (key, label, type, hint, extra = '') => `
    <div class="sui-lf-field">
      <label class="sui-lf-label" for="${id}-${key}">${esc(label)}${hint ? ` <span>${esc(hint)}</span>` : ''}</label>
      ${
        type === 'textarea'
          ? `<textarea class="sui-lf-area" id="${id}-${key}" name="${key}" ${extra}></textarea>`
          : `<input class="sui-lf-input${type === 'tel' || type === 'email' ? ' sui-lf-ltr' : ''}" id="${id}-${key}" name="${key}" type="${type}" ${extra}>`
      }
      <p class="sui-lf-err" id="${id}-${key}-err" aria-live="polite"></p>
    </div>`;

  function render() {
    if (done) {
      box.innerHTML = `<div class="sui-lf-form"><p class="sui-lf-note" data-kind="ok" role="status">${esc(successText)}</p>
        <button type="button" class="sui-lf-btn" data-act="again">שליחת פנייה נוספת</button></div>`;
      return;
    }
    box.innerHTML = `<form class="sui-lf-form" novalidate>
      <h2 class="sui-lf-title">${esc(title)}</h2>
      <p class="sui-lf-lead">${esc(lead)}</p>
      ${note ? `<p class="sui-lf-note" data-kind="${note.kind}" role="status">${esc(note.text)}</p>` : '<p class="sui-lf-note" data-kind="" role="status" hidden></p>'}
      ${field('name', 'שם', 'text', '(לא חובה)', 'autocomplete="name" maxlength="120"')}
      ${field('phone', 'טלפון', 'tel', '', 'autocomplete="tel" inputmode="tel" maxlength="25"')}
      ${field('email', 'אימייל', 'email', '', 'autocomplete="email" inputmode="email" maxlength="254"')}
      ${field('message', 'במה נוכל לעזור?', 'textarea', requireMessage ? '' : '(לא חובה)', 'maxlength="2000"')}
      <div class="sui-lf-hp" aria-hidden="true">
        <label for="${id}-hp">אל תמלאו את השדה הזה</label>
        <input id="${id}-hp" name="_hp" type="text" tabindex="-1" autocomplete="off">
      </div>
      <button type="submit" class="sui-lf-btn" ${busy ? 'disabled' : ''}>${esc(busy ? 'שולח…' : buttonLabel)}</button>
      <p class="sui-lf-small">צריך טלפון או אימייל — אחד מהם מספיק.</p>
    </form>`;
  }

  function showErrors(errors) {
    for (const key of ['name', 'phone', 'email', 'message']) {
      const input = box.querySelector(`#${id}-${key}`);
      const err = box.querySelector(`#${id}-${key}-err`);
      if (!input || !err) continue;
      if (errors[key]) {
        err.textContent = errors[key];
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', `${id}-${key}-err`);
      } else {
        err.textContent = '';
        input.removeAttribute('aria-invalid');
      }
    }
    const first = Object.keys(errors)[0];
    if (first) {
      const el = box.querySelector(`#${id}-${first}`);
      if (el) el.focus();
    }
  }

  async function post(payload) {
    if (submit) return submit(payload);
    const headers = { 'Content-Type': 'application/json' };
    const token = typeof appCheckToken === 'function' ? await appCheckToken() : appCheckToken;
    if (token) headers['X-Firebase-AppCheck'] = String(token);
    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload), credentials: 'omit', mode: 'cors' });
    let json = null;
    try {
      json = await res.json();
    } catch (_) {
      json = null;
    }
    if (!res.ok || !json || json.ok !== true) {
      throw new Error((json && json.error) || 'לא הצלחנו לשלוח את הפנייה. נסו שוב בעוד רגע.');
    }
    return json;
  }

  box.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act="again"]');
    if (!el) return;
    done = false;
    note = null;
    render();
  });

  box.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (busy) return;
    const get = (k) => {
      const el = box.querySelector(`#${id}-${k}`);
      return el ? el.value : '';
    };
    const payload = {
      source,
      siteId,
      name: get('name'),
      phone: get('phone'),
      email: get('email'),
      message: get('message'),
      _hp: (box.querySelector(`#${id}-hp`) || {}).value || '',
      pageUrl: typeof location !== 'undefined' ? location.href : '',
      utm: utmFromLocation(),
      ...(nextPath ? { _next: nextPath } : {}),
    };
    const { ok, errors } = validateClient(payload);
    if (requireMessage && !String(payload.message).trim()) errors.message = 'נשמח לכמה מילים על הפנייה.';
    if (!ok || errors.message) {
      note = null;
      render();
      showErrors(errors);
      return;
    }
    busy = true;
    note = null;
    render();
    try {
      const out = await post(payload);
      done = true;
      busy = false;
      render();
      if (onSuccess) onSuccess(out);
    } catch (e) {
      busy = false;
      note = { kind: 'bad', text: (e && e.message) || 'לא הצלחנו לשלוח את הפנייה. נסו שוב בעוד רגע.' };
      render();
    }
  });

  render();
  return {
    root,
    destroy() {
      root.remove();
    },
  };
}
