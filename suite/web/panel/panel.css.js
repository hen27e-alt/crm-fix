/**
 * The panel's stylesheet, as a JS template so the whole panel stays ONE import for a site.
 * Every selector is `.sui-` prefixed, every colour is a CSS variable, light and dark both defined,
 * and the layout is mobile-first (one column at 390px, two panes from 900px).
 */
export const PANEL_CSS = `
.sui-root{
  --sui-accent:#2f6f5e;--sui-accent-ink:#1d5446;
  --sui-bg:#ffffff;--sui-surface:#f6f5f7;--sui-surface-2:#ecebef;--sui-ink:#1c1b1f;--sui-muted:#5d5963;
  --sui-line:#dedbe2;--sui-btn:#2f6f5e;--sui-on-btn:#ffffff;
  --sui-ok:#17653a;--sui-ok-bg:rgba(23,101,58,.1);--sui-warn:#80560a;--sui-warn-bg:rgba(128,86,10,.11);
  --sui-bad:#b3261e;--sui-bad-bg:rgba(179,38,30,.09);--sui-info-bg:rgba(47,111,94,.1);
  --sui-radius:16px;--sui-shadow:0 10px 32px rgba(20,15,30,.18);
  --sui-font:var(--sui-font-family,system-ui,-apple-system,"Segoe UI","Heebo","Assistant",Arial,sans-serif);
  direction:rtl;font-family:var(--sui-font);font-size:16px;line-height:1.5;color:var(--sui-ink);background:var(--sui-bg);
  text-align:start;-webkit-text-size-adjust:100%;min-height:100%;display:block}
.sui-dark-vars{--sui-bg:#17161a;--sui-surface:#222026;--sui-surface-2:#2c2a32;--sui-ink:#f3f1f6;--sui-muted:#b6b1be;
  --sui-line:#3b3843;--sui-accent:#7fc9b4;--sui-accent-ink:#9ad8c6;--sui-btn:#5aab96;--sui-on-btn:#07211b;
  --sui-ok:#86d9a2;--sui-ok-bg:rgba(134,217,162,.14);--sui-warn:#f2c76f;--sui-warn-bg:rgba(242,199,111,.14);
  --sui-bad:#ff9a90;--sui-bad-bg:rgba(255,154,144,.14);--sui-info-bg:rgba(127,201,180,.12);
  --sui-shadow:0 10px 32px rgba(0,0,0,.55);color-scheme:dark}
@media (prefers-color-scheme:dark){.sui-root:not([data-theme="light"]){--sui-bg:#17161a;--sui-surface:#222026;--sui-surface-2:#2c2a32;--sui-ink:#f3f1f6;--sui-muted:#b6b1be;--sui-line:#3b3843;--sui-accent:#7fc9b4;--sui-accent-ink:#9ad8c6;--sui-btn:#5aab96;--sui-on-btn:#07211b;--sui-ok:#86d9a2;--sui-ok-bg:rgba(134,217,162,.14);--sui-warn:#f2c76f;--sui-warn-bg:rgba(242,199,111,.14);--sui-bad:#ff9a90;--sui-bad-bg:rgba(255,154,144,.14);--sui-info-bg:rgba(127,201,180,.12);--sui-shadow:0 10px 32px rgba(0,0,0,.55);color-scheme:dark}}
.sui-root[data-theme="dark"]{--sui-bg:#17161a;--sui-surface:#222026;--sui-surface-2:#2c2a32;--sui-ink:#f3f1f6;--sui-muted:#b6b1be;--sui-line:#3b3843;--sui-accent:#7fc9b4;--sui-accent-ink:#9ad8c6;--sui-btn:#5aab96;--sui-on-btn:#07211b;--sui-ok:#86d9a2;--sui-ok-bg:rgba(134,217,162,.14);--sui-warn:#f2c76f;--sui-warn-bg:rgba(242,199,111,.14);--sui-bad:#ff9a90;--sui-bad-bg:rgba(255,154,144,.14);--sui-info-bg:rgba(127,201,180,.12);--sui-shadow:0 10px 32px rgba(0,0,0,.55);color-scheme:dark}
.sui-root *,.sui-root *::before,.sui-root *::after{box-sizing:border-box}
.sui-root :focus-visible{outline:3px solid var(--sui-accent);outline-offset:2px;border-radius:6px}
.sui-shell{display:flex;flex-direction:column;min-height:100vh;min-height:100dvh;max-width:1200px;margin-inline:auto}
.sui-top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;padding:10px 16px;
  background:var(--sui-bg);border-bottom:1px solid var(--sui-line)}
.sui-brand{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
.sui-brand b{font-size:1.05rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sui-dot{flex:none;width:10px;height:10px;border-radius:50%;background:var(--sui-accent)}
.sui-main{flex:1;min-width:0;padding:16px 16px 92px}
.sui-nav{position:fixed;inset-inline:0;bottom:0;z-index:6;display:grid;grid-template-columns:repeat(3,1fr);
  gap:4px;padding:6px 8px;padding-bottom:max(6px,env(safe-area-inset-bottom));background:var(--sui-bg);
  border-top:1px solid var(--sui-line)}
.sui-nav button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:56px;
  border:0;background:transparent;color:var(--sui-muted);font:inherit;font-size:.8125rem;font-weight:600;
  border-radius:12px;cursor:pointer}
.sui-nav button[aria-current="page"]{color:var(--sui-accent-ink);background:var(--sui-info-bg)}
.sui-nav button:hover{background:var(--sui-surface)}
@media (min-width:900px){
  .sui-shell{flex-direction:row;align-items:flex-start}
  .sui-side{flex:none;width:220px;border-inline-end:1px solid var(--sui-line);padding:16px 12px;display:flex;flex-direction:column;gap:10px;
    position:sticky;top:0;max-height:100vh;max-height:100dvh;overflow:auto}
  .sui-side .sui-brand{flex:none;padding:4px 8px}
  .sui-top .sui-brand{display:none}
  .sui-top{justify-content:flex-end}
  .sui-nav{position:static;display:flex;flex-direction:column;border:0;padding:0;gap:4px;background:transparent}
  .sui-nav button{flex-direction:row;justify-content:flex-start;gap:10px;padding:0 14px;min-height:48px;font-size:.95rem}
  .sui-main{padding:20px 24px 40px}
  .sui-col{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
}
@media (max-width:899px){.sui-side{display:contents}.sui-side .sui-sidehead{display:none}}
.sui-h1{margin:0 0 2px;font-size:1.35rem;font-weight:800;line-height:1.25}
.sui-h2{margin:18px 0 8px;font-size:1.05rem;font-weight:700}
.sui-sub{margin:0 0 14px;color:var(--sui-muted);font-size:.9375rem}
.sui-card{background:var(--sui-surface);border:1px solid var(--sui-line);border-radius:var(--sui-radius);padding:14px}
.sui-stack{display:flex;flex-direction:column;gap:12px}
.sui-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sui-spread{display:flex;align-items:center;justify-content:space-between;gap:10px}
.sui-grow{flex:1;min-width:0}
.sui-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 16px;
  border-radius:12px;border:1px solid transparent;background:var(--sui-btn);color:var(--sui-on-btn);
  font:inherit;font-weight:700;cursor:pointer;text-decoration:none;white-space:nowrap}
.sui-btn[disabled],.sui-btn[aria-disabled="true"]{opacity:.5;cursor:not-allowed}
.sui-btn:not([disabled]):hover{filter:brightness(1.07)}
.sui-btn-ghost{background:var(--sui-bg);border-color:var(--sui-line);color:var(--sui-ink)}
.sui-btn-ghost:hover{background:var(--sui-surface-2)}
.sui-btn-quiet{background:transparent;color:var(--sui-accent-ink);padding:0 10px}
.sui-btn-quiet:hover{background:var(--sui-info-bg)}
.sui-btn-sm{min-height:44px;padding:0 12px;font-size:.9375rem;font-weight:600}
.sui-btn-block{width:100%}
.sui-chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:4px;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
.sui-chip{flex:none;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid var(--sui-line);
  background:var(--sui-bg);color:var(--sui-ink);font:inherit;font-size:.9375rem;font-weight:600;cursor:pointer}
.sui-chip[aria-pressed="true"]{background:var(--sui-accent);color:var(--sui-on-btn);border-color:transparent}
.sui-tag{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:1px 10px;border-radius:999px;
  font-size:.8125rem;font-weight:700;background:var(--sui-surface-2);color:var(--sui-ink);white-space:nowrap}
.sui-tag.sui-new{background:var(--sui-info-bg);color:var(--sui-accent-ink)}
.sui-tag.sui-open{background:var(--sui-warn-bg);color:var(--sui-warn)}
.sui-tag.sui-won{background:var(--sui-ok-bg);color:var(--sui-ok)}
.sui-tag.sui-lost,.sui-tag.sui-spam{background:var(--sui-bad-bg);color:var(--sui-bad)}
.sui-field{display:flex;flex-direction:column;gap:6px}
.sui-label{font-weight:600;font-size:.9375rem}
.sui-input,.sui-select,.sui-area{width:100%;min-height:44px;padding:8px 12px;border:1px solid var(--sui-line);
  border-radius:12px;background:var(--sui-bg);color:var(--sui-ink);font:inherit}
.sui-area{min-height:76px;resize:vertical;line-height:1.45}
.sui-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.sui-lead{background:var(--sui-surface);border:1px solid var(--sui-line);border-radius:var(--sui-radius);padding:14px;
  display:flex;flex-direction:column;gap:10px}
.sui-lead[data-status="new"]{border-inline-start:4px solid var(--sui-accent)}
.sui-lead h3{margin:0;font-size:1.05rem;font-weight:700;overflow-wrap:anywhere}
.sui-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:var(--sui-muted);font-size:.8125rem}
.sui-msg{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9375rem}
.sui-kv{margin:0;display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 10px;font-size:.875rem}
.sui-kv dt{color:var(--sui-muted)}
.sui-kv dd{margin:0;overflow-wrap:anywhere}
.sui-kv dd.sui-ltr{text-align:right}
.sui-ltr{direction:ltr;unicode-bidi:isolate}
.sui-actions{display:flex;gap:8px;flex-wrap:wrap}
.sui-actions .sui-btn{flex:1 1 auto;min-width:120px}
.sui-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media (min-width:700px){.sui-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
.sui-stat{background:var(--sui-surface);border:1px solid var(--sui-line);border-radius:14px;padding:12px}
.sui-stat .sui-k{display:block;font-size:.8125rem;color:var(--sui-muted)}
.sui-stat .sui-v{display:block;font-size:1.5rem;font-weight:800;line-height:1.2;overflow-wrap:anywhere}
.sui-stat .sui-v small{font-size:.8125rem;font-weight:600;color:var(--sui-muted)}
.sui-bars{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.sui-bar{display:grid;grid-template-columns:5.5rem minmax(0,1fr) 2.5rem;align-items:center;gap:8px;font-size:.875rem}
.sui-bar i{display:block;height:14px;border-radius:7px;background:var(--sui-accent);min-width:2px}
.sui-bar.sui-nodata i{background:repeating-linear-gradient(45deg,var(--sui-surface-2),var(--sui-surface-2) 5px,var(--sui-line) 5px,var(--sui-line) 10px);width:100%}
.sui-bar b{text-align:start;font-variant-numeric:tabular-nums}
.sui-note{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:12px;font-size:.9375rem;
  background:var(--sui-info-bg);border:1px solid var(--sui-line)}
.sui-note.sui-isbad{background:var(--sui-bad-bg);color:var(--sui-bad);border-color:color-mix(in srgb,var(--sui-bad) 35%,transparent)}
.sui-note.sui-iswarn{background:var(--sui-warn-bg);color:var(--sui-warn);border-color:color-mix(in srgb,var(--sui-warn) 35%,transparent)}
.sui-note p{margin:0}
.sui-note ul{margin:6px 0 0;padding-inline-start:18px}
.sui-empty{text-align:center;padding:36px 12px;color:var(--sui-muted)}
.sui-skel{height:92px;border-radius:var(--sui-radius);background:linear-gradient(90deg,var(--sui-surface) 25%,var(--sui-surface-2) 50%,var(--sui-surface) 75%);background-size:200% 100%;animation:sui-shim 1.2s linear infinite}
@keyframes sui-shim{to{background-position:-200% 0}}
.sui-toast{position:fixed;inset-inline:16px;bottom:88px;margin-inline:auto;max-width:360px;z-index:9;
  padding:12px 16px;border-radius:12px;background:var(--sui-ink);color:var(--sui-bg);text-align:center;
  box-shadow:var(--sui-shadow);opacity:0;transform:translateY(8px);transition:opacity .2s,transform .2s;pointer-events:none}
.sui-toast[data-show="true"]{opacity:1;transform:none}
@media (min-width:900px){.sui-toast{bottom:24px}}
.sui-signin{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
  min-height:70vh;text-align:center;padding:24px 16px}
.sui-signin p{margin:0;color:var(--sui-muted);max-width:34ch}
.sui-vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.sui-i{flex:none}
@media (prefers-reduced-motion:reduce){.sui-root *{animation-duration:.001ms!important;transition-duration:.001ms!important}}
`;
