'use strict';
/**
 * צ׳אט באתר (channel: 'web') — ווידג׳ט אחד, בלי ספריות, בלי סודות.
 *
 * מה הוא עושה: כפתור צף, חלון שיחה בעברית (RTL), שולח כל הודעה ל-callable של השרת ומציג את תשובת
 * הבוט. כשהמטפל/ת לוקחת את השיחה (humanTakeover) הווידג׳ט עובר למשיכה תקופתית (poll) כדי להציג
 * תשובות אנושיות.
 *
 * מה הוא *לא* עושה: אין בו טוקן, מפתח או כתיבה ל-Firestore. כל מה שהוא יודע לעשות זה לקרוא ל-callable
 * אחד. הזיהוי של המבקר הוא מזהה מקרי שנשמר ב-localStorage בלבד — אין קוקי, אין מעקב, אין PII.
 *
 * הפעלה (שתי שורות ב-HTML של האתר):
 *   <script>window.SUITE_CHAT = { projectId: 'my-project', region: 'europe-west1', siteId: 'default' };</script>
 *   <script src="/widgets/chat.js" defer></script>
 *
 * עם App Check (מומלץ): להעביר פונקציית callable משלכם במקום fetch, למשל
 *   window.SUITE_CHAT = { siteId: 'default', call: (data) => httpsCallable(functions, 'webChat')(data).then(r => r.data) };
 * כך ה-SDK של Firebase מצרף את אסימון ה-App Check. בלי זה, ה-callable חייב להיות פתוח — וזה בדיוק
 * מה שכתוב ב-BOT.md סעיף 10.
 *
 * הפונקציה בשרת (`webChatCore` ב-`functions/src/webhooks.js`) אינה מופיעה בטבלת ה-callables של
 * CONTRACT.md. אם מי שמחבר את `functions/index.js` לא מחבר אותה — הווידג׳ט הזה לא פעיל, ואפשר למחוק
 * את הקובץ בלי לשבור שום דבר אחר.
 */
(function () {
  const CFG = Object.assign(
    {
      projectId: '',
      region: 'europe-west1',
      callableName: 'webChat',
      siteId: 'default',
      title: 'צ׳אט',
      launcherLabel: 'דברו איתנו',
      placeholder: 'כתבו הודעה…',
      openingHint: 'ההודעה הראשונה נענית על ידי בוט אוטומטי.',
      errorText: 'ההודעה לא נשלחה. נסו שוב בעוד רגע.',
      pollMs: 6000,
      call: null,
    },
    window.SUITE_CHAT || {}
  );

  const STORE_KEY = 'suiteChat.visitor';
  const MAX_LEN = 1000;
  const endpoint = () => `https://${CFG.region}-${CFG.projectId}.cloudfunctions.net/${CFG.callableName}`;

  // ---- state ----
  let visitorId = read(STORE_KEY) || '';
  let lastAt = 0;
  let takeover = false;
  let polling = null;
  let busy = false;

  function read(k) {
    try {
      return window.localStorage.getItem(k) || '';
    } catch (_) {
      return '';
    }
  }
  function write(k, v) {
    try {
      window.localStorage.setItem(k, v);
    } catch (_) {
      /* private mode: the conversation simply does not survive a reload */
    }
  }

  /** The one network call. Uses the callable protocol ({data:…} in, {result:…} out). */
  async function call(data) {
    if (typeof CFG.call === 'function') return CFG.call(data);
    const res = await fetch(endpoint(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error('call_failed');
    return body.result || body.data || body;
  }

  // ---- UI ----
  const el = (tag, props = {}, kids = []) => {
    const n = document.createElement(tag);
    Object.assign(n, props);
    for (const k of [].concat(kids)) n.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return n;
  };

  const css = `
.suite-chat,.suite-chat *{box-sizing:border-box;font-family:inherit}
.suite-chat{position:fixed;inset-inline-end:16px;inset-block-end:16px;z-index:2147483000;direction:rtl}
.suite-chat__btn{display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 18px;font-size:15px;font-weight:600;cursor:pointer;background:#1f3b73;color:#fff;box-shadow:0 6px 20px rgba(0,0,0,.22)}
.suite-chat__btn:focus-visible{outline:3px solid #ffbf47;outline-offset:2px}
.suite-chat__panel{display:none;flex-direction:column;width:min(360px,calc(100vw - 32px));height:min(520px,calc(100vh - 120px));background:#fff;color:#17202e;border-radius:14px;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.28)}
.suite-chat--open .suite-chat__panel{display:flex}
.suite-chat--open .suite-chat__btn{display:none}
.suite-chat__head{display:flex;align-items:center;justify-content:space-between;background:#1f3b73;color:#fff;padding:10px 14px;font-weight:600}
.suite-chat__close{background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:0 4px}
.suite-chat__hint{font-size:12px;padding:8px 14px;background:#f4f6fb;color:#44506b;border-block-end:1px solid #e3e8f2}
.suite-chat__log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.suite-chat__msg{max-width:85%;padding:8px 12px;border-radius:12px;font-size:14px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.suite-chat__msg--bot{align-self:flex-start;background:#eef1f8}
.suite-chat__msg--user{align-self:flex-end;background:#1f3b73;color:#fff}
.suite-chat__msg--note{align-self:center;background:#fff6e5;color:#6b4e00;font-size:12px}
.suite-chat__btns{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 8px}
.suite-chat__chip{border:1px solid #c6cfe3;background:#fff;border-radius:999px;padding:6px 12px;font-size:13px;cursor:pointer}
.suite-chat__form{display:flex;gap:6px;padding:10px;border-block-start:1px solid #e3e8f2}
.suite-chat__input{flex:1;border:1px solid #c6cfe3;border-radius:10px;padding:9px 12px;font-size:14px;min-width:0}
.suite-chat__send{border:0;background:#1f3b73;color:#fff;border-radius:10px;padding:9px 14px;font-size:14px;cursor:pointer}
.suite-chat__send[disabled]{opacity:.5;cursor:default}
@media (prefers-color-scheme:dark){
.suite-chat__panel{background:#131a26;color:#e9eef7}
.suite-chat__hint{background:#1b2433;color:#aab6cd;border-color:#263047}
.suite-chat__msg--bot{background:#1e2838}
.suite-chat__chip{background:#1b2433;color:#e9eef7;border-color:#334058}
.suite-chat__form{border-color:#263047}
.suite-chat__input{background:#1b2433;color:#e9eef7;border-color:#334058}
}`;

  const root = el('div', { className: 'suite-chat' });
  const log = el('div', { className: 'suite-chat__log', role: 'log', ariaLive: 'polite' });
  const chips = el('div', { className: 'suite-chat__btns' });
  const input = el('input', { className: 'suite-chat__input', type: 'text', maxLength: MAX_LEN, placeholder: CFG.placeholder, autocomplete: 'off', ariaLabel: CFG.placeholder });
  const send = el('button', { className: 'suite-chat__send', type: 'submit' }, 'שליחה');
  const form = el('form', { className: 'suite-chat__form' }, [input, send]);
  const launcher = el('button', { className: 'suite-chat__btn', type: 'button' }, CFG.launcherLabel);
  const closeBtn = el('button', { className: 'suite-chat__close', type: 'button', ariaLabel: 'סגירה' }, '×');
  const panel = el('div', { className: 'suite-chat__panel', role: 'dialog', ariaLabel: CFG.title }, [
    el('div', { className: 'suite-chat__head' }, [el('span', {}, CFG.title), closeBtn]),
    el('div', { className: 'suite-chat__hint' }, CFG.openingHint),
    log,
    chips,
    form,
  ]);

  function bubble(text, kind) {
    const node = el('div', { className: `suite-chat__msg suite-chat__msg--${kind}` }, String(text || ''));
    log.appendChild(node);
    log.scrollTop = log.scrollHeight;
  }
  function showButtons(list) {
    chips.textContent = '';
    for (const b of Array.isArray(list) ? list.slice(0, 7) : []) {
      const chip = el('button', { className: 'suite-chat__chip', type: 'button' }, b.label || b.value || '');
      chip.addEventListener('click', () => submit(b.label || b.value, b.value));
      chips.appendChild(chip);
    }
  }

  async function submit(text, payload) {
    const body = String(text || '').trim().slice(0, MAX_LEN);
    if (!body || busy) return;
    busy = true;
    send.disabled = true;
    input.value = '';
    bubble(body, 'user');
    showButtons([]);
    try {
      const r = await call({ action: 'send', visitorId, text: body, payload: payload || '', siteId: CFG.siteId, clientMsgId: 'c' + Date.now().toString(36) });
      if (r && r.visitorId && r.visitorId !== visitorId) {
        visitorId = r.visitorId;
        write(STORE_KEY, visitorId);
      }
      lastAt = Math.max(lastAt, Number(r && r.at) || Date.now());
      if (r && r.reply && r.reply.text) {
        bubble(r.reply.text, 'bot');
        showButtons(r.reply.buttons);
      }
      if (r && r.humanTakeover) {
        if (!takeover) bubble('השיחה הועברה לנציג אנושי.', 'note');
        takeover = true;
        startPolling();
      }
    } catch (_) {
      bubble(CFG.errorText, 'note');
    } finally {
      busy = false;
      send.disabled = false;
      input.focus();
    }
  }

  /** Only runs while the panel is open and a human took over: the bot's replies arrive in the response. */
  function startPolling() {
    if (polling || !takeover) return;
    polling = setInterval(async () => {
      if (document.hidden || !root.classList.contains('suite-chat--open')) return;
      try {
        const r = await call({ action: 'poll', visitorId, since: lastAt, siteId: CFG.siteId });
        for (const m of (r && r.messages) || []) {
          bubble(m.text, 'bot');
          lastAt = Math.max(lastAt, Number(m.at) || 0);
        }
      } catch (_) {
        /* a failed poll is retried on the next tick */
      }
    }, Math.max(3000, Number(CFG.pollMs) || 6000));
  }
  function stopPolling() {
    if (polling) clearInterval(polling);
    polling = null;
  }

  let greeted = false;
  function open() {
    root.classList.add('suite-chat--open');
    input.focus();
    if (!greeted) {
      greeted = true;
      // An empty first turn asks the server for the bot notice + greeting, so the wording lives in
      // sites/{siteId} and not in this file.
      submit('שלום');
    }
    startPolling();
  }
  function close() {
    root.classList.remove('suite-chat--open');
    stopPolling();
    launcher.focus();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(input.value);
  });
  launcher.addEventListener('click', open);
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && root.classList.contains('suite-chat--open')) close();
  });

  function mount() {
    if (!CFG.projectId && typeof CFG.call !== 'function') {
      // Nothing to talk to: stay invisible rather than show a button that fails.
      return;
    }
    document.head.appendChild(el('style', { textContent: css }));
    root.appendChild(panel);
    root.appendChild(launcher);
    document.body.appendChild(root);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();

  window.SuiteChat = { open, close, submit, get visitorId() {
    return visitorId;
  } };
})();
