/**
 * studio.js — the content studio in the suite panel.
 *
 * Write once, adapt per network, approve, schedule. The publishing itself belongs to the scheduler
 * package (`scheduler/`): this panel never talks to a social network and never schedules by itself —
 * it calls `saveContent` / `scheduleContent`, and `scheduleContent` hands the post to the scheduler's
 * `createScheduledPost`.
 *
 * Mount it with an injected backend so it can run against the real callables or against a mock:
 *
 *   import { createStudio } from './studio.js';
 *   const studio = createStudio({
 *     mount: document.getElementById('studio'),
 *     siteId: 'bach',
 *     api: {
 *       listContent(),            // -> {items:[item]}
 *       saveContent(data),        // -> item          (callable `saveContent`)
 *       scheduleContent(data),    // -> item          (callable `scheduleContent`)
 *       listMedia(),              // -> {items:[media]}
 *       uploadMedia(blob, {name}),// -> {path, contentType, size, width, height, url}
 *       mediaUrl(media),          // -> string        (a display URL for a stored path)
 *       listAccounts(),           // -> [{accountId, network, displayName, status}]  (scheduler)
 *       listPosts(),              // -> [{postId, status, statusLabel, targets[]}]   (scheduler)
 *     },
 *   });
 *
 * Every piece of user text is escaped with `esc()` before it reaches innerHTML.
 */
import { NETWORKS, NETWORK_NAMES, CREATIVE_SIZES, CTAS, STATUS_LABELS, LIMITS, esc, checkTargets, checkFile, countHashtags } from './studio-networks.js';
import { PRESETS, PRESET_IDS, renderCreative, exportCreative, cropToAspect, loadImage, canvasToBlob, fontsReady } from './studio-creative.js';

const DOW = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const TABS = [
  { id: 'compose', label: 'כתיבה' },
  { id: 'media', label: 'מדיה' },
  { id: 'creative', label: 'קריאייטיב' },
  { id: 'calendar', label: 'לוח שנה' },
];

const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmtDate = (ms) => {
  const d = new Date(ms);
  return `${d.getDate()} ב${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const localInput = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const errText = (err) => (err && err.message ? String(err.message) : 'אירעה שגיאה. נסו שוב.');

export function createStudio({ mount, api, siteId = 'default', now = () => Date.now(), theme = null }) {
  if (!mount) throw new Error('studio: mount element is required');
  const root = document.createElement('div');
  root.className = 'sst';
  if (theme) root.dataset.theme = theme;
  mount.appendChild(root);

  const state = {
    tab: 'compose',
    items: [],
    media: [],
    accounts: [],
    posts: [],
    msg: null, // {kind:'ok'|'bad'|'warn', text}
    busy: false,
    draft: blankDraft(),
    activeVariant: null,
    creative: { size: '1:1', preset: 'calm', headline: '', subtitle: '', cta: CTAS[0], mediaPath: '', logoPath: '' },
    crop: { mediaPath: '', aspect: '1:1', zoom: 1 },
    cal: { mode: 'month', cursor: startOfMonth(new Date(now())) },
    dragItemId: '',
  };
  const urlCache = new Map();
  const imgCache = new Map();

  function blankDraft() {
    return { itemId: '', kind: 'post', siteId, title: '', body: '', networks: ['facebook'], variants: {}, media: [], status: 'draft', creative: null, scheduledAt: null, scheduledPosts: [] };
  }
  function startOfMonth(d) {
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }

  // ---------------------------------------------------------------- data
  async function refresh() {
    const [content, media] = await Promise.all([safe(() => api.listContent()), safe(() => api.listMedia())]);
    state.items = (content && content.items) || [];
    state.media = (media && media.items) || [];
    state.accounts = (await safe(() => api.listAccounts())) || [];
    state.posts = (await safe(() => api.listPosts())) || [];
    render();
  }
  async function safe(fn) {
    try {
      return await fn();
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
      return null;
    }
  }
  function mediaUrl(m) {
    if (!m) return '';
    const key = m.path || m;
    if (urlCache.has(key)) return urlCache.get(key);
    const url = (api.mediaUrl && api.mediaUrl(m)) || m.url || '';
    urlCache.set(key, url);
    return url;
  }
  const mediaByPath = (path) => state.media.find((m) => m.path === path) || null;

  // ---------------------------------------------------------------- shell
  function render() {
    const tab = state.tab;
    root.innerHTML = `
      <div class="sst-head">
        <h2 class="sst-title">אולפן תוכן</h2>
        <span class="sst-pill" data-s="${esc(state.draft.status)}">${esc(STATUS_LABELS[state.draft.status] || state.draft.status)}</span>
      </div>
      <div class="sst-tabs" role="tablist" aria-label="מסכי האולפן">
        ${TABS.map((t) => `<button type="button" class="sst-tab" role="tab" id="sst-tab-${t.id}" data-tab="${t.id}" aria-selected="${t.id === tab}" aria-controls="sst-panel-${t.id}">${esc(t.label)}</button>`).join('')}
      </div>
      <div id="sst-msg" role="status" aria-live="polite">${state.msg ? `<p class="sst-msg sst-msg--${esc(state.msg.kind)}">${esc(state.msg.text)}</p>` : ''}</div>
      <div role="tabpanel" id="sst-panel-${tab}" aria-labelledby="sst-tab-${tab}">${panel(tab)}</div>
      <dialog class="sst-dialog" id="sst-sched"></dialog>
    `;
    if (tab === 'creative') paintCreative();
    if (tab === 'media' && state.crop.mediaPath) paintCrop();
  }

  function panel(tab) {
    if (tab === 'compose') return composePanel();
    if (tab === 'media') return mediaPanel();
    if (tab === 'creative') return creativePanel();
    return calendarPanel();
  }

  // ---------------------------------------------------------------- compose
  function report() {
    return checkTargets(state.draft, state.draft.networks);
  }
  function blockers() {
    return Object.values(report()).flatMap((r) => r.problems);
  }

  function composePanel() {
    const d = state.draft;
    const rep = report();
    const blocked = blockers();
    const activeMedia = d.media[0] ? mediaByPath(d.media[0].path) || d.media[0] : null;
    const variantNet = state.activeVariant && d.networks.includes(state.activeVariant) ? state.activeVariant : d.networks[0] || '';
    const v = (d.variants && d.variants[variantNet]) || {};
    const spec = NETWORKS[variantNet];
    const vText = v.text || '';
    const vLimit = spec ? (d.media.length ? spec.maxTextWithMedia : spec.maxText) : 0;
    const vUsed = (vText || d.body).length;

    return `
    <div class="sst-grid sst-grid--two">
      <section class="sst-card" aria-labelledby="sst-h-write">
        <h3 id="sst-h-write">הרעיון</h3>
        <label class="sst-field" for="sst-kind"><span>סוג</span>
          <select class="sst-select" id="sst-kind" data-act="kind">
            <option value="post" ${d.kind === 'post' ? 'selected' : ''}>פוסט</option>
            <option value="ad" ${d.kind === 'ad' ? 'selected' : ''}>קריאייטיב לפרסום</option>
          </select>
        </label>
        <label class="sst-field" for="sst-title"><span>כותרת (חובה ליוטיוב, עד ${NETWORKS.youtube.maxTitle} תווים)</span>
          <input class="sst-input" id="sst-title" data-act="title" maxlength="${LIMITS.maxTitle}" value="${esc(d.title)}" dir="rtl">
        </label>
        <label class="sst-field" for="sst-body"><span>הטקסט המשותף</span>
          <textarea class="sst-textarea" id="sst-body" data-act="body" maxlength="${LIMITS.maxBody}" dir="rtl" placeholder="מה רוצים לספר?">${esc(d.body)}</textarea>
        </label>
        <p class="sst-count">${d.body.length} תווים · ${countHashtags(d.body)} האשטגים</p>

        <h4>רשתות</h4>
        <div class="sst-chips" role="group" aria-label="רשתות לפרסום">
          ${NETWORK_NAMES.map((n) => {
            const on = d.networks.includes(n);
            const bad = on && rep[n] && rep[n].problems.length;
            return `<button type="button" class="sst-chip" data-act="net" data-net="${n}" aria-pressed="${on}" data-blocked="${bad ? 1 : 0}">${esc(NETWORKS[n].label)}</button>`;
          }).join('')}
        </div>

        <h4 style="margin-top:14px">מדיה</h4>
        <div class="sst-row">
          ${activeMedia ? `<img class="sst-lib-thumb" style="width:72px;height:72px" alt="המדיה שצורפה" src="${esc(mediaUrl(activeMedia))}">` : '<p class="sst-hint">לא צורפה מדיה. אינסטגרם, טיקטוק ויוטיוב לא יכולים לפרסם בלי מדיה.</p>'}
          <button type="button" class="sst-btn" data-act="go-media">בחירה מהספרייה</button>
          ${activeMedia ? '<button type="button" class="sst-btn" data-act="clear-media">הסרה</button>' : ''}
        </div>

        <h4 style="margin-top:14px">גרסה לכל רשת</h4>
        <div class="sst-chips" role="group" aria-label="בחירת רשת לעריכת גרסה">
          ${d.networks.map((n) => `<button type="button" class="sst-chip" data-act="vtab" data-net="${n}" aria-pressed="${n === variantNet}">${esc(NETWORKS[n].label)}</button>`).join('') || '<p class="sst-hint">בחרו רשת כדי לכתוב לה גרסה.</p>'}
        </div>
        ${variantNet
          ? `<label class="sst-field" for="sst-variant" style="margin-top:8px"><span>טקסט ל${esc(spec.label)} (ריק = הטקסט המשותף)</span>
               <textarea class="sst-textarea" id="sst-variant" data-act="variant" data-net="${variantNet}" dir="rtl" placeholder="${esc(d.body || 'אותו טקסט')}">${esc(vText)}</textarea>
             </label>
             <p class="sst-count" data-over="${vUsed > vLimit ? 1 : 0}">${vUsed} / ${vLimit} תווים${spec.maxHashtags ? ` · ${countHashtags(vText || d.body)} / ${spec.maxHashtags} האשטגים` : ''}</p>
             <p class="sst-hint">${esc(spec.notes)}</p>`
          : ''}

        ${d.kind === 'ad' ? adFields() : ''}

        ${blocked.length ? `<div class="sst-msg sst-msg--bad" id="sst-blockers"><strong>לא ניתן לאשר עדיין:</strong><ul>${blocked.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : '<p class="sst-msg sst-msg--ok">כל הרשתות שנבחרו יכולות לקבל את התוכן הזה.</p>'}

        <div class="sst-row" style="margin-top:12px">
          <button type="button" class="sst-btn" data-act="save" ${state.busy ? 'disabled' : ''}>שמירה כטיוטה</button>
          <button type="button" class="sst-btn sst-btn--primary" data-act="approve" ${blocked.length || state.busy ? 'disabled' : ''} ${blocked.length ? 'aria-describedby="sst-blockers"' : ''}>אישור</button>
          <button type="button" class="sst-btn" data-act="open-sched" ${d.status === 'approved' && !state.busy ? '' : 'disabled'}>תזמון…</button>
          <button type="button" class="sst-btn" data-act="new">פריט חדש</button>
        </div>
        ${d.status === 'draft' ? '<p class="sst-hint">תזמון אפשרי רק אחרי אישור.</p>' : ''}
        ${d.status === 'scheduled' ? `<p class="sst-msg sst-msg--warn">הפריט מתוזמן ל${esc(fmtDate(d.scheduledAt))} ואינו ניתן לעריכה. ביטול תזמון נעשה במסך המתזמן.</p>` : ''}
      </section>

      <section class="sst-card" aria-labelledby="sst-h-prev">
        <h3 id="sst-h-prev">תצוגה מקדימה לכל רשת</h3>
        <div class="sst-previews">${d.networks.map((n) => previewCard(n, rep[n])).join('') || '<p class="sst-hint">אין רשת שנבחרה.</p>'}</div>
        ${itemsList()}
      </section>
    </div>`;
  }

  function adFields() {
    const c = state.draft.creative || {};
    return `
      <h4 style="margin-top:14px">מבנה הקריאייטיב</h4>
      <label class="sst-field" for="sst-ad-head"><span>כותרת (עד ${LIMITS.maxHeadline})</span>
        <input class="sst-input" id="sst-ad-head" data-act="ad" data-k="headline" maxlength="${LIMITS.maxHeadline}" value="${esc(c.headline || '')}" dir="rtl"></label>
      <label class="sst-field" for="sst-ad-text"><span>טקסט ראשי (עד ${LIMITS.maxPrimaryText})</span>
        <input class="sst-input" id="sst-ad-text" data-act="ad" data-k="primaryText" maxlength="${LIMITS.maxPrimaryText}" value="${esc(c.primaryText || '')}" dir="rtl"></label>
      <div class="sst-row">
        <label class="sst-field" for="sst-ad-cta" style="flex:1 1 140px"><span>כפתור</span>
          <select class="sst-select" id="sst-ad-cta" data-act="ad" data-k="cta">${CTAS.map((t) => `<option ${c.cta === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <label class="sst-field" for="sst-ad-size" style="flex:1 1 140px"><span>מידה</span>
          <select class="sst-select" id="sst-ad-size" data-act="ad" data-k="size">${Object.values(CREATIVE_SIZES).map((s) => `<option value="${s.id}" ${c.size === s.id ? 'selected' : ''}>${esc(s.label)} · ${s.width}×${s.height}</option>`).join('')}</select></label>
      </div>
      <p class="sst-hint">הקריאייטיב מיוצר כאן ומיועד לפרסום אורגני או להעלאה ידנית למנהל המודעות. ניהול תקציבי מודעות אינו חלק מהאולפן.</p>`;
  }

  function previewCard(n, r) {
    const spec = NETWORKS[n];
    if (!spec || !r) return '';
    const m = state.draft.media[0] ? mediaByPath(state.draft.media[0].path) || state.draft.media[0] : null;
    const shown = r.text.slice(0, r.limit);
    return `
      <article class="sst-prev" data-ok="${r.ok ? 1 : 0}" data-net="${n}" aria-label="תצוגה מקדימה ל${esc(spec.label)}">
        <header class="sst-prev-head"><span class="sst-dot" aria-hidden="true"></span>${esc(spec.label)}
          <span class="sst-count" data-over="${r.used > r.limit ? 1 : 0}" style="margin-inline-start:auto">${r.used}/${r.limit}</span>
        </header>
        <div class="sst-prev-body">
          ${m && m.kind === 'image' ? `<img class="sst-prev-media" data-aspect="${esc(m.aspect || '1:1')}" src="${esc(mediaUrl(m))}" alt="">` : ''}
          ${m && m.kind === 'video' ? `<div class="sst-prev-media" data-aspect="${esc(m.aspect || '9:16')}" aria-label="סרטון"></div>` : ''}
          ${spec.maxTitle && r.title ? `<p class="sst-prev-text"><strong>${esc(r.title)}</strong></p>` : ''}
          <p class="sst-prev-text">${esc(shown) || '<span class="sst-hint">אין טקסט</span>'}</p>
          ${r.problems.length ? `<div class="sst-msg sst-msg--bad" data-role="blocked"><ul>${r.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}
          ${r.notices.length ? `<div class="sst-msg sst-msg--warn">${r.notices.map((x) => esc(x)).join('<br>')}</div>` : ''}
        </div>
      </article>`;
  }

  function itemsList() {
    if (!state.items.length) return '';
    const rows = state.items
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 8)
      .map(
        (i) => `<li style="margin-bottom:6px"><button type="button" class="sst-btn" style="width:100%;text-align:start" data-act="open" data-id="${esc(i.itemId)}">
            <span class="sst-pill" data-s="${esc(i.status)}">${esc(STATUS_LABELS[i.status] || i.status)}</span>
            ${esc(i.title || i.body || '(ללא כותרת)')}</button></li>`
      )
      .join('');
    return `<h4 style="margin-top:16px">פריטים אחרונים</h4><ul style="list-style:none;padding:0;margin:0">${rows}</ul>`;
  }

  // ---------------------------------------------------------------- media library
  function mediaPanel() {
    const sel = state.draft.media[0] ? state.draft.media[0].path : '';
    return `
    <div class="sst-grid sst-grid--two">
      <section class="sst-card" aria-labelledby="sst-h-lib">
        <h3 id="sst-h-lib">ספריית מדיה</h3>
        <label class="sst-field" for="sst-file"><span>העלאת קובץ (JPEG, PNG, WebP, MP4, MOV, WebM)</span>
          <input class="sst-input" type="file" id="sst-file" data-act="upload" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"></label>
        <p class="sst-hint">תמונה עד ${Math.round(LIMITS.maxImageBytes / 1048576)} מגה-בייט, סרטון עד ${Math.round(LIMITS.maxVideoBytes / 1048576)} מגה-בייט. הקבצים נשמרים בנתיב של הבעלים ב-Firebase Storage, והשרת בודק סוג וגודל מחדש.</p>
        ${state.media.length
          ? `<div class="sst-lib">${state.media
              .map(
                (m) => `<div class="sst-lib-item" aria-current="${m.path === sel}">
                  ${m.kind === 'image' ? `<img src="${esc(mediaUrl(m))}" alt="${esc(m.name || 'מדיה')}">` : '<div class="sst-lib-thumb sst-lib-video" role="img" aria-label="סרטון">סרטון</div>'}
                  <span class="sst-lib-name">${esc(m.name || m.path.split('/').pop())}</span>
                  <span class="sst-count">${m.width && m.height ? `${m.width}×${m.height}` : ''} ${esc(m.aspect || '')}</span>
                  <button type="button" class="sst-btn" data-act="use" data-path="${esc(m.path)}">שימוש בפריט</button>
                  ${m.kind === 'image' ? `<button type="button" class="sst-btn" data-act="crop" data-path="${esc(m.path)}">חיתוך</button>` : ''}
                </div>`
              )
              .join('')}</div>`
          : '<div class="sst-drop">אין עדיין קבצים. העלו תמונה או סרטון.</div>'}
      </section>
      <section class="sst-card" aria-labelledby="sst-h-crop">
        <h3 id="sst-h-crop">חיתוך והתאמת יחס</h3>
        ${state.crop.mediaPath
          ? `<div class="sst-chips" role="group" aria-label="יחס צדדים">
               ${Object.values(CREATIVE_SIZES).map((s) => `<button type="button" class="sst-chip" data-act="crop-aspect" data-aspect="${s.id}" aria-pressed="${state.crop.aspect === s.id}">${esc(s.label)}</button>`).join('')}
             </div>
             <label class="sst-field" for="sst-zoom" style="margin-top:10px"><span>זום</span>
               <input class="sst-input" type="range" id="sst-zoom" min="1" max="3" step="0.1" value="${state.crop.zoom}" data-act="crop-zoom"></label>
             <div class="sst-canvas-wrap"><canvas id="sst-crop-canvas" aria-label="תצוגת חיתוך"></canvas></div>
             <div class="sst-row" style="margin-top:10px">
               <button type="button" class="sst-btn sst-btn--primary" data-act="crop-save">שמירת החיתוך כקובץ חדש</button>
               <button type="button" class="sst-btn" data-act="crop-cancel">ביטול</button>
             </div>`
          : '<p class="sst-hint">בחרו תמונה בספרייה ולחצו "חיתוך" כדי להתאים אותה ל-1:1, 4:5, 9:16 או 16:9. החיתוך נעשה בדפדפן בלבד.</p>'}
      </section>
    </div>`;
  }

  async function paintCrop() {
    const m = mediaByPath(state.crop.mediaPath);
    const canvas = root.querySelector('#sst-crop-canvas');
    if (!m || !canvas) return;
    try {
      const img = await getImage(mediaUrl(m));
      const size = CREATIVE_SIZES[state.crop.aspect] || CREATIVE_SIZES['1:1'];
      // keep the preview inside the card whatever the ratio is: a 9:16 crop must not be 960px tall
      const maxWidth = Math.min(420, Math.round(460 * (size.width / size.height)));
      cropToAspect(img, state.crop.aspect, { canvas, zoom: Number(state.crop.zoom) || 1, maxWidth });
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    }
  }

  async function getImage(url) {
    if (!url) throw new Error('אין תמונה לטעינה.');
    if (imgCache.has(url)) return imgCache.get(url);
    const img = await loadImage(url);
    imgCache.set(url, img);
    return img;
  }

  // ---------------------------------------------------------------- creative composer
  function creativePanel() {
    const c = state.creative;
    const size = CREATIVE_SIZES[c.size];
    return `
    <div class="sst-grid sst-grid--two">
      <section class="sst-card" aria-labelledby="sst-h-cr">
        <h3 id="sst-h-cr">מחבר התמונות</h3>
        <label class="sst-field" for="sst-cr-head"><span>כותרת</span>
          <input class="sst-input" id="sst-cr-head" data-act="cr" data-k="headline" maxlength="${LIMITS.maxHeadline}" value="${esc(c.headline)}" dir="rtl"></label>
        <label class="sst-field" for="sst-cr-sub"><span>כותרת משנה</span>
          <input class="sst-input" id="sst-cr-sub" data-act="cr" data-k="subtitle" maxlength="${LIMITS.maxPrimaryText}" value="${esc(c.subtitle)}" dir="rtl"></label>
        <div class="sst-row">
          <label class="sst-field" for="sst-cr-cta" style="flex:1 1 150px"><span>כפתור</span>
            <select class="sst-select" id="sst-cr-cta" data-act="cr" data-k="cta">${CTAS.map((t) => `<option ${c.cta === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
          <label class="sst-field" for="sst-cr-size" style="flex:1 1 150px"><span>מידה</span>
            <select class="sst-select" id="sst-cr-size" data-act="cr" data-k="size">${Object.values(CREATIVE_SIZES).map((s) => `<option value="${s.id}" ${c.size === s.id ? 'selected' : ''}>${esc(s.label)} · ${s.width}×${s.height}</option>`).join('')}</select></label>
        </div>
        <h4>סגנון</h4>
        <div class="sst-chips" role="group" aria-label="סגנון">
          ${PRESET_IDS.map((p) => `<button type="button" class="sst-chip" data-act="cr-preset" data-preset="${p}" aria-pressed="${c.preset === p}">${esc(PRESETS[p].label)}</button>`).join('')}
        </div>
        <h4 style="margin-top:12px">רקע ולוגו</h4>
        <div class="sst-row">
          <label class="sst-field" for="sst-cr-bg" style="flex:1 1 180px"><span>תמונת רקע</span>
            <select class="sst-select" id="sst-cr-bg" data-act="cr" data-k="mediaPath">
              <option value="">צבע / גרדיאנט</option>
              ${state.media.filter((m) => m.kind === 'image').map((m) => `<option value="${esc(m.path)}" ${c.mediaPath === m.path ? 'selected' : ''}>${esc(m.name || m.path.split('/').pop())}</option>`).join('')}
            </select></label>
          <label class="sst-field" for="sst-cr-logo" style="flex:1 1 180px"><span>לוגו</span>
            <select class="sst-select" id="sst-cr-logo" data-act="cr" data-k="logoPath">
              <option value="">בלי לוגו</option>
              ${state.media.filter((m) => m.kind === 'image').map((m) => `<option value="${esc(m.path)}" ${c.logoPath === m.path ? 'selected' : ''}>${esc(m.name || m.path.split('/').pop())}</option>`).join('')}
            </select></label>
        </div>
        <div class="sst-row">
          <button type="button" class="sst-btn sst-btn--primary" data-act="cr-export">ייצוא PNG ${size.width}×${size.height}</button>
          <button type="button" class="sst-btn" data-act="cr-save">שמירה לספריית המדיה</button>
        </div>
        <p class="sst-hint">הטקסט נחתך אוטומטית לגודל שנכנס בשוליים הבטוחים, בכתיב מימין לשמאל, בגופני האתר.</p>
      </section>
      <section class="sst-card" aria-labelledby="sst-h-cr-prev">
        <h3 id="sst-h-cr-prev">תצוגה (${esc(size.label)})</h3>
        <div class="sst-canvas-wrap"><canvas id="sst-cr-canvas" aria-label="תצוגת הקריאייטיב"></canvas></div>
      </section>
    </div>`;
  }

  async function paintCreative() {
    const canvas = root.querySelector('#sst-cr-canvas');
    if (!canvas) return;
    const c = state.creative;
    await fontsReady();
    let image = null;
    let logo = null;
    try {
      if (c.mediaPath) image = await getImage(mediaUrl(mediaByPath(c.mediaPath)));
      if (c.logoPath) logo = await getImage(mediaUrl(mediaByPath(c.logoPath)));
    } catch (_) {
      /* a missing picture must not break the preview */
    }
    const size = CREATIVE_SIZES[c.size];
    const scale = Math.min(1, 520 / size.width);
    renderCreative(canvas, { ...c, image, logo, scale });
    canvas.dataset.ready = '1';
  }

  // ---------------------------------------------------------------- calendar
  function targetPills(item) {
    const ids = new Set((item.scheduledPosts || []).map((p) => p.postId));
    const posts = state.posts.filter((p) => ids.has(p.postId));
    const pills = [];
    for (const p of posts) {
      for (const t of p.targets || []) {
        const name = (NETWORKS[t.network] && NETWORKS[t.network].label) || t.label || t.network;
        pills.push(`<span class="sst-pill" data-s="${esc(t.status === 'sent' ? 'published' : t.status === 'failed' ? 'failed' : 'scheduled')}" title="${esc(t.error || '')}">${esc(name)}: ${esc(t.statusLabel || t.status)}</span>`);
      }
    }
    if (!pills.length && item.status === 'scheduled') pills.push('<span class="sst-pill">המתזמן עדיין לא דיווח</span>');
    return pills.length ? `<div class="sst-targets">${pills.join('')}</div>` : '';
  }

  function calendarPanel() {
    const { mode, cursor } = state.cal;
    const byDay = new Map();
    const undated = [];
    for (const i of state.items) {
      if (i.scheduledAt) {
        const k = dayKey(new Date(i.scheduledAt));
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(i);
      } else undated.push(i);
    }
    const label = mode === 'month' ? `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}` : weekLabel(cursor);
    return `
      <section class="sst-card">
        <div class="sst-cal-head">
          <span class="sst-cal-month" aria-live="polite">${esc(label)}</span>
          <button type="button" class="sst-btn" data-act="cal-prev" aria-label="${mode === 'month' ? 'החודש הקודם' : 'השבוע הקודם'}">→</button>
          <button type="button" class="sst-btn" data-act="cal-today">היום</button>
          <button type="button" class="sst-btn" data-act="cal-next" aria-label="${mode === 'month' ? 'החודש הבא' : 'השבוע הבא'}">←</button>
          <div class="sst-chips">
            <button type="button" class="sst-chip" data-act="cal-mode" data-mode="month" aria-pressed="${mode === 'month'}">חודש</button>
            <button type="button" class="sst-chip" data-act="cal-mode" data-mode="week" aria-pressed="${mode === 'week'}">שבוע</button>
          </div>
        </div>
        <div class="sst-legend" aria-hidden="true">
          ${['draft', 'approved', 'scheduled', 'published'].map((s) => `<span class="sst-legend-i" data-s="${s}">${esc(STATUS_LABELS[s])}</span>`).join('')}
        </div>
        ${mode === 'month' ? monthGrid(byDay) : weekList(byDay)}
        ${agenda(byDay)}
        <h4 style="margin-top:14px">ללא תאריך</h4>
        ${undated.length
          ? `<ul style="list-style:none;padding:0;margin:0">${undated
              .map(
                (i) => `<li style="margin-bottom:6px"><button type="button" class="sst-item" draggable="true" data-act="open" data-id="${esc(i.itemId)}" data-s="${esc(i.status)}">
                  ${esc(STATUS_LABELS[i.status])} · ${esc(i.title || i.body || '(ללא כותרת)')}</button></li>`
              )
              .join('')}</ul>`
          : '<p class="sst-hint">אין פריטים בלי תאריך.</p>'}
        <p class="sst-hint">גרירת פריט מאושר על יום פותחת את חלון התזמון עם התאריך הזה. פריט שכבר מתוזמן נמצא אצל המתזמן — ביטול נעשה שם.</p>
      </section>`;
  }

  /** Everything in the visible range, in full. On a phone this is the readable surface, not the grid. */
  function agenda(byDay) {
    const { mode, cursor } = state.cal;
    let from;
    let to;
    if (mode === 'month') {
      from = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      to = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    } else {
      from = new Date(cursor);
      from.setDate(from.getDate() - from.getDay());
      to = new Date(from);
      to.setDate(from.getDate() + 6);
    }
    const items = [];
    for (const [key, list] of byDay) {
      const d = new Date(`${key}T00:00`);
      if (d >= new Date(from.getFullYear(), from.getMonth(), from.getDate()) && d <= to) items.push(...list);
    }
    items.sort((a, b) => (a.scheduledAt || 0) - (b.scheduledAt || 0));
    if (!items.length) return `<h4 style="margin-top:14px">פריטים בתצוגה</h4><p class="sst-hint">אין פריטים ${mode === 'month' ? 'בחודש' : 'בשבוע'} הזה.</p>`;
    return `<h4 style="margin-top:14px">פריטים בתצוגה</h4>
      <ul class="sst-agenda">${items
        .map(
          (i) => `<li class="sst-agenda-i">
            <button type="button" class="sst-btn" style="width:100%;text-align:start;justify-content:flex-start" data-act="open" data-id="${esc(i.itemId)}">
              <span class="sst-pill" data-s="${esc(i.status)}">${esc(STATUS_LABELS[i.status] || i.status)}</span>
              <span class="sst-count">${esc(fmtDate(i.scheduledAt))}</span>
              ${esc(i.title || i.body || '(ללא כותרת)')}
            </button>
            ${targetPills(i)}
          </li>`
        )
        .join('')}</ul>`;
  }

  function weekLabel(cursor) {
    const s = new Date(cursor);
    s.setDate(s.getDate() - s.getDay());
    const e = new Date(s);
    e.setDate(e.getDate() + 6);
    return `${s.getDate()} ב${MONTHS[s.getMonth()]} – ${e.getDate()} ב${MONTHS[e.getMonth()]} ${e.getFullYear()}`;
  }

  function dayCell(d, items, dim) {
    const today = dayKey(new Date(now())) === dayKey(d);
    return `<div class="sst-day" data-act="day" data-date="${dayKey(d)}" data-today="${today ? 1 : 0}" data-dim="${dim ? 1 : 0}" role="group" aria-label="${d.getDate()} ב${MONTHS[d.getMonth()]}">
      <span class="sst-day-n">${d.getDate()}</span>
      ${items
        .map(
          (i) => `<button type="button" class="sst-item" draggable="true" data-act="open" data-id="${esc(i.itemId)}" data-s="${esc(i.status)}" title="${esc(fmtDate(i.scheduledAt))}" aria-label="${esc(`${STATUS_LABELS[i.status] || i.status}: ${i.title || i.body || 'ללא כותרת'}`)}">${esc(`${pad2(new Date(i.scheduledAt).getHours())}:${pad2(new Date(i.scheduledAt).getMinutes())}`)} ${esc(i.title || i.body || '(ללא כותרת)')}</button>`
        )
        .join('')}
    </div>`;
  }

  function monthGrid(byDay) {
    const cursor = state.cal.cursor;
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      cells.push(dayCell(d, byDay.get(dayKey(d)) || [], d.getMonth() !== cursor.getMonth()));
    }
    return `<div class="sst-cal">${DOW.map((x) => `<div class="sst-cal-dow">${x}</div>`).join('')}${cells.join('')}</div>`;
  }

  function weekList(byDay) {
    const s = new Date(state.cal.cursor);
    s.setDate(s.getDate() - s.getDay());
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(s);
      d.setDate(s.getDate() + i);
      const items = byDay.get(dayKey(d)) || [];
      rows.push(`<div class="sst-week-row">
        <div class="sst-week-day">יום ${DOW[d.getDay()]}׳<br>${d.getDate()} ב${MONTHS[d.getMonth()]}</div>
        <div data-act="day" data-date="${dayKey(d)}" class="sst-day" style="min-height:56px">
          ${items.length
            ? items
                .map(
                  (i) => `<div><button type="button" class="sst-item" draggable="true" data-act="open" data-id="${esc(i.itemId)}" data-s="${esc(i.status)}">${esc(fmtDate(i.scheduledAt))} · ${esc(i.title || i.body || '(ללא כותרת)')}</button>${targetPills(i)}</div>`
                )
                .join('')
            : '<span class="sst-hint">פנוי</span>'}
        </div>
      </div>`);
    }
    return `<div class="sst-week">${rows.join('')}</div>`;
  }

  // ---------------------------------------------------------------- schedule dialog
  function openSchedule(dateKey) {
    const d = state.draft;
    if (d.status !== 'approved') {
      state.msg = { kind: 'warn', text: 'אפשר לתזמן רק פריט מאושר. אשרו אותו קודם.' };
      return render();
    }
    const dlg = root.querySelector('#sst-sched');
    const when = dateKey ? new Date(`${dateKey}T10:00`).getTime() : now() + 3600000;
    const groups = d.networks
      .map((n) => {
        const accs = state.accounts.filter((a) => a.network === n);
        if (!accs.length) return `<p class="sst-msg sst-msg--bad">ל${esc(NETWORKS[n].label)} אין חשבון מחובר. חברו חשבון או הסירו את הרשת.</p>`;
        return `<fieldset style="border:0;padding:0;margin:0 0 8px"><legend style="font-weight:600">${esc(NETWORKS[n].label)}</legend>
          ${accs
            .map(
              (a) => `<label class="sst-row" style="gap:6px"><input type="checkbox" name="acc" value="${esc(a.accountId)}" ${a.status === 'active' ? 'checked' : 'disabled'} style="min-width:24px;min-height:24px">
                <span>${esc(a.displayName || a.accountId)}${a.status === 'active' ? '' : ' (מנותק)'}</span></label>`
            )
            .join('')}</fieldset>`;
      })
      .join('');
    dlg.innerHTML = `
      <form method="dialog" id="sst-sched-form">
        <h3 style="margin:0 0 10px;font-family:var(--sst-display)">תזמון פרסום</h3>
        <label class="sst-field" for="sst-when"><span>מועד הפרסום</span>
          <input class="sst-input" type="datetime-local" id="sst-when" name="when" value="${localInput(when)}" required></label>
        ${groups}
        <p class="sst-hint">המתזמן מקבל פוסט נפרד לכל רשת, עם הגרסה שנכתבה לה. פייסבוק דורש לפחות ${NETWORKS.facebook.minLeadMinutes} דקות מראש, יוטיוב ${NETWORKS.youtube.minLeadMinutes}.</p>
        <div class="sst-row" style="margin-top:10px">
          <button type="button" class="sst-btn sst-btn--primary" data-act="do-sched">תזמון</button>
          <button type="button" class="sst-btn" data-act="close-sched">ביטול</button>
        </div>
      </form>`;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  // ---------------------------------------------------------------- actions
  function payload(status) {
    const d = state.draft;
    const out = {
      itemId: d.itemId || undefined,
      kind: d.kind,
      siteId: d.siteId || siteId,
      title: d.title,
      body: d.body,
      networks: d.networks,
      variants: d.variants,
      media: d.media.map((m) => ({ path: m.path })),
      status,
    };
    if (d.kind === 'ad') out.creative = d.creative || {};
    return out;
  }

  async function doSave(status) {
    state.busy = true;
    render();
    try {
      const saved = await api.saveContent(payload(status));
      loadItem(saved);
      state.msg = { kind: 'ok', text: status === 'approved' ? 'הפריט אושר ואפשר לתזמן אותו.' : 'נשמר כטיוטה.' };
      await refreshQuiet();
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    } finally {
      state.busy = false;
      render();
    }
  }

  async function refreshQuiet() {
    const content = await safe(() => api.listContent());
    if (content && content.items) state.items = content.items;
    state.posts = (await safe(() => api.listPosts())) || state.posts;
  }

  function loadItem(i) {
    if (!i) return;
    state.draft = {
      itemId: i.itemId || '',
      kind: i.kind || 'post',
      siteId: i.siteId || siteId,
      title: i.title || '',
      body: i.body || '',
      networks: Array.isArray(i.networks) && i.networks.length ? i.networks.slice() : ['facebook'],
      variants: JSON.parse(JSON.stringify(i.variants || {})),
      media: Array.isArray(i.media) ? i.media.slice() : [],
      status: i.status || 'draft',
      creative: i.creative || null,
      scheduledAt: i.scheduledAt || null,
      scheduledPosts: i.scheduledPosts || [],
    };
    state.activeVariant = state.draft.networks[0] || null;
  }

  async function doSchedule(form) {
    const when = form.querySelector('#sst-when');
    const accountIds = [...form.querySelectorAll('input[name="acc"]:checked')].map((c) => c.value);
    const at = when && when.value ? new Date(when.value).getTime() : NaN;
    if (!Number.isFinite(at)) {
      state.msg = { kind: 'bad', text: 'בחרו מועד תקין.' };
      return render();
    }
    if (!accountIds.length) {
      state.msg = { kind: 'bad', text: 'בחרו לפחות חשבון אחד לפרסום.' };
      return render();
    }
    state.busy = true;
    try {
      const res = await api.scheduleContent({ itemId: state.draft.itemId, accountIds, scheduledAt: at });
      state.draft.status = 'scheduled';
      state.draft.scheduledAt = (res && res.scheduledAt) || at;
      state.draft.scheduledPosts = (res && res.scheduledPosts) || [];
      state.msg = { kind: 'ok', text: `הפריט תוזמן ל${fmtDate(state.draft.scheduledAt)} והועבר למתזמן.` };
      await refreshQuiet();
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    } finally {
      state.busy = false;
      const dlg = root.querySelector('#sst-sched');
      if (dlg && dlg.open && typeof dlg.close === 'function') dlg.close();
      render();
    }
  }

  async function doUpload(file) {
    const problem = checkFile(file);
    if (problem) {
      state.msg = { kind: 'bad', text: problem };
      return render();
    }
    state.busy = true;
    try {
      const res = await api.uploadMedia(file, { name: file.name || 'media' });
      state.msg = { kind: 'ok', text: 'הקובץ הועלה לספרייה.' };
      const media = await safe(() => api.listMedia());
      state.media = (media && media.items) || state.media;
      if (res && res.path) urlCache.set(res.path, res.url || mediaUrl(res));
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    } finally {
      state.busy = false;
      render();
    }
  }

  async function saveCrop() {
    const canvas = root.querySelector('#sst-crop-canvas');
    const src = mediaByPath(state.crop.mediaPath);
    if (!canvas || !src) return;
    state.busy = true;
    try {
      const img = await getImage(mediaUrl(src));
      const full = cropToAspect(img, state.crop.aspect, { zoom: Number(state.crop.zoom) || 1 });
      const blob = await canvasToBlob(full, 'image/png');
      blob.name = `crop-${state.crop.aspect.replace(':', 'x')}.png`;
      await api.uploadMedia(blob, { name: blob.name });
      const media = await safe(() => api.listMedia());
      state.media = (media && media.items) || state.media;
      state.crop.mediaPath = '';
      state.msg = { kind: 'ok', text: 'החיתוך נשמר כקובץ חדש בספרייה.' };
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    } finally {
      state.busy = false;
      render();
    }
  }

  async function exportPng({ save }) {
    state.busy = true;
    try {
      const c = state.creative;
      let image = null;
      let logo = null;
      if (c.mediaPath) image = await getImage(mediaUrl(mediaByPath(c.mediaPath)));
      if (c.logoPath) logo = await getImage(mediaUrl(mediaByPath(c.logoPath)));
      const { blob, width, height } = await exportCreative({ ...c, image, logo });
      blob.name = `creative-${c.size.replace(':', 'x')}.png`;
      if (save) {
        await api.uploadMedia(blob, { name: blob.name });
        const media = await safe(() => api.listMedia());
        state.media = (media && media.items) || state.media;
        state.msg = { kind: 'ok', text: `הקריאייטיב נשמר בספרייה (${width}×${height}).` };
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = blob.name;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        state.msg = { kind: 'ok', text: `קובץ PNG יוצא בגודל ${width}×${height}.` };
        root.dataset.exported = `${width}x${height}`;
      }
    } catch (err) {
      state.msg = { kind: 'bad', text: errText(err) };
    } finally {
      state.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act], [data-tab]');
    if (!el || !root.contains(el)) return;
    const act = el.dataset.act;
    if (el.dataset.tab) {
      state.tab = el.dataset.tab;
      state.msg = null;
      return render();
    }
    switch (act) {
      case 'net': {
        const n = el.dataset.net;
        const list = state.draft.networks;
        const i = list.indexOf(n);
        if (i >= 0) {
          list.splice(i, 1);
          delete state.draft.variants[n];
        } else list.push(n);
        if (!state.draft.networks.includes(state.activeVariant)) state.activeVariant = state.draft.networks[0] || null;
        return render();
      }
      case 'vtab':
        state.activeVariant = el.dataset.net;
        return render();
      case 'go-media':
        state.tab = 'media';
        return render();
      case 'clear-media':
        state.draft.media = [];
        return render();
      case 'use': {
        const m = mediaByPath(el.dataset.path);
        if (m) state.draft.media = [{ path: m.path, kind: m.kind, contentType: m.contentType, size: m.size, width: m.width, height: m.height, aspect: m.aspect }];
        state.tab = 'compose';
        state.msg = { kind: 'ok', text: 'המדיה צורפה לפריט.' };
        return render();
      }
      case 'crop':
        state.crop = { mediaPath: el.dataset.path, aspect: '1:1', zoom: 1 };
        return render();
      case 'crop-aspect':
        state.crop.aspect = el.dataset.aspect;
        return render();
      case 'crop-save':
        return saveCrop();
      case 'crop-cancel':
        state.crop.mediaPath = '';
        return render();
      case 'cr-preset':
        state.creative.preset = el.dataset.preset;
        return render();
      case 'cr-export':
        return exportPng({ save: false });
      case 'cr-save':
        return exportPng({ save: true });
      case 'save':
        return doSave('draft');
      case 'approve':
        return doSave('approved');
      case 'new':
        state.draft = blankDraft();
        state.activeVariant = null;
        state.msg = null;
        return render();
      case 'open': {
        const item = state.items.find((i) => i.itemId === el.dataset.id);
        if (item) {
          loadItem(item);
          state.tab = 'compose';
          state.msg = null;
        }
        return render();
      }
      case 'open-sched':
        return openSchedule('');
      case 'do-sched':
        return doSchedule(root.querySelector('#sst-sched-form'));
      case 'close-sched': {
        const dlg = root.querySelector('#sst-sched');
        if (dlg && typeof dlg.close === 'function') dlg.close();
        else if (dlg) dlg.removeAttribute('open');
        return undefined;
      }
      case 'cal-mode':
        state.cal.mode = el.dataset.mode;
        return render();
      case 'cal-today':
        state.cal.cursor = new Date(now());
        return render();
      case 'cal-prev':
      case 'cal-next': {
        const step = act === 'cal-next' ? 1 : -1;
        const c = new Date(state.cal.cursor);
        if (state.cal.mode === 'month') c.setMonth(c.getMonth() + step);
        else c.setDate(c.getDate() + 7 * step);
        state.cal.cursor = c;
        return render();
      }
      case 'day':
        if (state.draft.itemId && state.draft.status === 'approved') return openSchedule(el.dataset.date);
        state.msg = { kind: 'warn', text: 'בחרו פריט מאושר (מהרשימה) ואז לחצו על יום כדי לתזמן אותו.' };
        return render();
      default:
        return undefined;
    }
  });

  root.addEventListener('input', (ev) => {
    const el = ev.target;
    const act = el.dataset ? el.dataset.act : '';
    if (!act) return;
    if (act === 'title' || act === 'body') {
      state.draft[act] = el.value;
      return softRender(act === 'title' ? '#sst-title' : '#sst-body');
    }
    if (act === 'variant') {
      const n = el.dataset.net;
      state.draft.variants[n] = { ...(state.draft.variants[n] || {}), text: el.value };
      return softRender('#sst-variant');
    }
    if (act === 'kind') {
      state.draft.kind = el.value;
      if (el.value === 'ad' && !state.draft.creative) state.draft.creative = { headline: '', primaryText: '', cta: CTAS[0], size: '1:1' };
      return render();
    }
    if (act === 'ad') {
      state.draft.creative = { ...(state.draft.creative || {}), [el.dataset.k]: el.value };
      return undefined;
    }
    if (act === 'cr') {
      state.creative[el.dataset.k] = el.value;
      if (el.dataset.k === 'mediaPath' || el.dataset.k === 'logoPath' || el.dataset.k === 'size') return render();
      return paintCreative();
    }
    if (act === 'crop-zoom') {
      state.crop.zoom = Number(el.value) || 1;
      return paintCrop();
    }
    if (act === 'upload') {
      const file = el.files && el.files[0];
      if (file) return doUpload(file);
    }
    return undefined;
  });

  /** Re-renders the composer without losing the caret in the field being typed in. */
  let softTimer = null;
  function softRender(focusSel) {
    if (softTimer) clearTimeout(softTimer);
    softTimer = setTimeout(() => {
      const el = root.querySelector(focusSel);
      const pos = el && el.selectionStart;
      render();
      const again = root.querySelector(focusSel);
      if (again) {
        again.focus();
        if (typeof pos === 'number' && again.setSelectionRange) {
          try {
            again.setSelectionRange(pos, pos);
          } catch (_) {
            /* a non-text input has no selection */
          }
        }
      }
    }, 140);
  }

  root.addEventListener('dragstart', (ev) => {
    const el = ev.target.closest('[data-act="open"]');
    if (!el) return;
    state.dragItemId = el.dataset.id;
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragover', (ev) => {
    const day = ev.target.closest('[data-act="day"]');
    if (!day || !state.dragItemId) return;
    ev.preventDefault();
    day.dataset.over = '1';
  });
  root.addEventListener('dragleave', (ev) => {
    const day = ev.target.closest('[data-act="day"]');
    if (day) day.dataset.over = '0';
  });
  root.addEventListener('drop', (ev) => {
    const day = ev.target.closest('[data-act="day"]');
    if (!day || !state.dragItemId) return;
    ev.preventDefault();
    const item = state.items.find((i) => i.itemId === state.dragItemId);
    state.dragItemId = '';
    if (!item) return;
    if (item.status === 'scheduled' || item.status === 'published') {
      state.msg = { kind: 'warn', text: 'פריט מתוזמן או שפורסם נמצא אצל המתזמן. בטלו שם את התזמון ואז תזמנו מחדש.' };
      return render();
    }
    if (item.status !== 'approved') {
      state.msg = { kind: 'warn', text: 'אפשר לתזמן רק פריט מאושר. פתחו אותו, אשרו, ואז גררו ליום.' };
      return render();
    }
    loadItem(item);
    render();
    return openSchedule(day.dataset.date);
  });

  render();
  refresh();

  return {
    root,
    state,
    refresh,
    render,
    loadItem,
    get draft() {
      return state.draft;
    },
    setTab(t) {
      state.tab = t;
      render();
    },
    report,
  };
}

export default createStudio;
