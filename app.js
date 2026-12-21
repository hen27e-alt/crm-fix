
document.documentElement.setAttribute('dir','rtl');document.documentElement.setAttribute('lang','he');
// ═══════════════════════════════════════════════════════════════
// DATA
// ═══════════════════════════════════════════════════════════════
const SK = 'crm_pro_v3';
let S = {
  view: 'home', pid: null, tab: 'overview', recent: [], featured: null,
  projects: [], posts: [],
  conns: {
    facebook:  { on:false, token:'', page:'' },
    instagram: { on:false, token:'', user:'' },
    youtube:   { on:false, token:'', channel:'' },
    telegram:  { on:false, token:'', chat:'' },
    whatsapp:  { on:false, token:'', phone:'' },
    tiktok:    { on:false, token:'' }
  }
};
let _saveOk=true;
const _isObj=o=>!!o&&typeof o==='object'&&!Array.isArray(o);
const _safeId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(s);
// כתובת מותרת: http(s) מלאה או נתיב יחסי. כל סכמה אחרת (javascript:, data:, file:) נפסלת.
function safeUrl(u){
  if(typeof u!=='string')return'';
  u=u.trim();if(!u)return'';
  if(/^https?:\/\/[^\s]+$/i.test(u))return u;
  if(/^(?![a-z][a-z0-9+.-]*:)(?!\/\/)[\w.\/-]+$/i.test(u))return u;
  return'';
}
function absUrl(u){try{return new URL(u,location.href).href;}catch(e){return'';}}
function normalizeState(){
  const VIEWS=['home','projects','social','dashboard','detail'];
  if(!VIEWS.includes(S.view))S.view='home';
  if(!Array.isArray(S.projects))S.projects=[];
  const seen=new Set();
  S.projects=S.projects.filter(_isObj).map(p=>{
    if(!_safeId(p.id)||seen.has(p.id))p.id=uid();
    seen.add(p.id);
    p.name=typeof p.name==='string'?p.name:'';
    ['emoji','description','category'].forEach(k=>{if(typeof p[k]!=='string')p[k]='';});
    p.url=safeUrl(p.url);
    if(!['active','paused','done'].includes(p.status))p.status='active';
    ['tasks','notes','contacts','campaigns'].forEach(k=>{p[k]=Array.isArray(p[k])?p[k].filter(_isObj):[];});
    p.tasks.forEach(t=>{if(!_safeId(t.id))t.id=uid();t.text=String(t.text??'');});
    p.notes.forEach(n=>{if(!_safeId(n.id))n.id=uid();n.body=String(n.body??'');});
    p.contacts.forEach(c=>{if(!_safeId(c.id))c.id=uid();c.name=String(c.name??'');});
    return p;
  });
  if(!Array.isArray(S.posts))S.posts=[];
  S.posts=S.posts.filter(_isObj).map(x=>{if(!_safeId(x.id))x.id=uid();x.text=String(x.text??'');x.platforms=Array.isArray(x.platforms)?x.platforms.filter(k=>typeof k==='string'):[];return x;});
  if(!_isObj(S.conns))S.conns={};
  S.recent=Array.isArray(S.recent)?S.recent.filter(_safeId):[];
  if(S.featured&&!_safeId(S.featured))S.featured=null;
  if(S.pid&&!_safeId(S.pid))S.pid=null;
}
function load(){
  let raw=null;try{raw=localStorage.getItem(SK);}catch(e){}
  if(raw){
    let p=null;try{p=JSON.parse(raw);}catch(e){}
    if(_isObj(p)){S={...S,...p};}
    else{try{localStorage.setItem(SK+'_backup',raw);}catch(e){}}
  }
  normalizeState();
}
function save(){
  try{localStorage.setItem(SK,JSON.stringify(S));_saveOk=true;return true;}
  catch(e){if(_saveOk)toast('לא ניתן לשמור: אחסון הדפדפן מלא או חסום','error');_saveOk=false;return false;}
}

// Project color palettes
const PALETTES=[
  ['#8b5cf6','#ec4899'],
  ['#3b82f6','#06b6d4'],
  ['#f43f5e','#fb923c'],
  ['#312e81','#6d28d9'],
  ['#059669','#10b981'],
  ['#f59e0b','#ef4444'],
  ['#0891b2','#6c63ff'],
];
const SEED_PAL={'seed-bi':0,'seed-cm':1,'seed-pb':2,'seed-kb':3,'seed-game':4,'seed-dror':5};
function projPalIdx(p){
  if(SEED_PAL[p.id]!==undefined) return SEED_PAL[p.id];
  let h=0;for(const c of p.id)h=(h*31+c.charCodeAt(0))>>>0;
  return h%PALETTES.length;
}
function projGrad(p){const[a,b]=projG(p);return`linear-gradient(135deg,${a},${b})`;}
function projColor1(p){return projG(p)[0];}

const _pi=(bg,t)=>`<span class="pi" style="background:${bg}">${t}</span>`;
const PLATS = {
  facebook:  {name:'Facebook', icon:_pi('#1877F2','f'), mode:'שיתוף בלחיצה'},
  instagram: {name:'Instagram',icon:_pi('linear-gradient(135deg,#F58529,#DD2A7B,#8134AF)','ig'), mode:'שיתוף בלחיצה'},
  youtube:   {name:'YouTube',  icon:_pi('#FF0000','▶'), mode:'שיתוף בלחיצה'},
  telegram:  {name:'Telegram', icon:_pi('#229ED9','T'), mode:'שליחה אוטומטית', fields:[{id:'token',label:'Bot Token',type:'password',ph:'123456:ABC-DEF...'},{id:'chat',label:'Chat ID / ערוץ',type:'text',ph:'@mychannel'}]},
  whatsapp:  {name:'WhatsApp', icon:_pi('#25D366','W'), mode:'שיתוף בלחיצה'},
  tiktok:    {name:'TikTok',   icon:_pi('#111','♪'), mode:'שיתוף בלחיצה'}
};
// ═══════════════════════════════════════════════════════════════
// NAV
// ═══════════════════════════════════════════════════════════════
let _editPid = null;
function nav(view){
  S.view=view;
  if(view!=='detail'){S.pid=null;history.replaceState(null,'',location.pathname);}
  syncNav(); syncTopbar(); render();
}
function syncNav(){
  document.querySelectorAll('.bn-item').forEach(el=>{
    const v=el.dataset.view;
    el.classList.toggle('active', v===S.view||(S.view==='detail'&&v==='projects'));
  });
}
function syncTopbar(){
  const isBrand=S.view==='home'||S.view==='projects'||S.view==='dashboard';
  document.getElementById('tb-brand').style.display=isBrand?'':'none';
  document.getElementById('tb-title').style.display=isBrand?'none':'';
  const titles={social:'מדיה חברתית',detail:'ניהול אפליקציה'};
  document.getElementById('tb-title').textContent=titles[S.view]||'';
  document.getElementById('tb-search').style.display=(S.view==='home'||S.view==='projects'||S.view==='dashboard')?'':'none';
  const fabLabels={home:'+ אפליקציה',projects:'+ אפליקציה',social:'פרסם',detail:'ערוך',dashboard:'+ אפליקציה'};
  document.getElementById('bn-fab').title=fabLabels[S.view]||'+';
}
function topbarAction(){
  const a={
    home:()=>openProjectModal(),dashboard:()=>openProjectModal(),projects:()=>openProjectModal(),
    social:()=>publishPost(),
    detail:()=>openProjectModal(S.pid)
  };
  (a[S.view]||function(){})();
}
function render(){
  const c=document.getElementById('content');c.innerHTML='';
  ({home:renderHome,dashboard:renderDash,projects:renderProjects,social:renderSocial,detail:renderDetail}[S.view]||renderHome)();
}

// ═══════════════════════════════════════════════════════════════
// DASHBOARD
// ═══════════════════════════════════════════════════════════════
function renderDash(){
  const c=document.getElementById('content');
  const allTasks=S.projects.flatMap(p=>p.tasks||[]);
  const done=allTasks.filter(t=>t.done).length;
  const connCount=Object.values(S.conns).filter(x=>x.on).length;
  const sentPosts=S.posts.filter(p=>p.status==='sent').length;
  c.innerHTML=`
  <div class="stats-grid">
    <div class="stat-card" role="button" tabindex="0" onclick="nav('projects')"><div class="stat-icon">📁</div><div class="stat-val">${S.projects.length}</div><div class="stat-label">פרוייקטים</div></div>
    <div class="stat-card"><div class="stat-icon">✅</div><div class="stat-val">${done}/${allTasks.length}</div><div class="stat-label">משימות</div></div>
    <div class="stat-card" role="button" tabindex="0" onclick="nav('social')"><div class="stat-icon">📡</div><div class="stat-val">${connCount}</div><div class="stat-label">פלטפורמות מחוברות</div></div>
    <div class="stat-card" role="button" tabindex="0" onclick="nav('social')"><div class="stat-icon">🚀</div><div class="stat-val">${sentPosts}</div><div class="stat-label">פוסטים שנשלחו</div></div>
  </div>
  <div class="section-head">הפרוייקטים שלי</div>
  <div class="projects-grid" style="margin-bottom:20px">${S.projects.slice(0,6).map(projCard).join('')}</div>
  ${S.posts.length>0?`<div class="card"><div class="card-header"><div class="card-title">🕐 פוסטים אחרונים</div></div>${postsTableHTML('all',5)}</div>`:''}
  `;
}

// ═══════════════════════════════════════════════════════════════
// PROJECTS LIST
// ═══════════════════════════════════════════════════════════════
function renderProjects(){
  const c=document.getElementById('content');
  if(S.projects.length===0){
    c.innerHTML=`<div class="empty"><div class="empty-icon">📂</div><div class="empty-text">אין פרוייקטים עדיין</div><button class="btn btn-primary" onclick="openProjectModal()">+ פרוייקט חדש</button></div>`;
    return;
  }
  c.innerHTML=`<div class="projects-grid" id="proj-grid">${S.projects.map(projCard).join('')}</div>`;
}
function projCard(p){
  const tasks=p.tasks||[];const done=tasks.filter(t=>t.done).length;
  const pct=tasks.length?Math.round(done/tasks.length*100):0;
  const grad=projGrad(p);
  const col1=projColor1(p);
  return`<div class="project-card" role="button" tabindex="0" aria-label="${esc(p.name)}" onclick="openProject('${p.id}')">
    <div class="proj-logo" style="background:${grad}">
      <div class="proj-logo-overlay"></div>
      ${logoHTML(p,60)}
    </div>
    <div class="proj-card-body">
      <div class="proj-card-name">${esc(p.name)}</div>
      <div class="proj-card-status">${sLabel(p.status)} · ${pct}%</div>
      <div class="proj-bar"><div class="proj-bar-fill" style="width:${pct}%;background:${col1}"></div></div>
    </div>
  </div>`;
}
function filterP(status){
  const g=document.getElementById('proj-grid');if(!g)return;
  const list=status==='all'?S.projects:S.projects.filter(p=>p.status===status);
  g.innerHTML=list.length===0?`<div style="grid-column:1/-1;padding:40px;text-align:center;color:var(--muted)">אין פרוייקטים</div>`:list.map(projCard).join('');
}

// ═══════════════════════════════════════════════════════════════
// PROJECT DETAIL
// ═══════════════════════════════════════════════════════════════
function openProject(id){S.pid=id;S.tab='overview';S.view='detail';history.replaceState(null,'','#'+id);syncNav();syncTopbar();render();}
function copyProjectLink(id){
  const url=location.origin+location.pathname+'#'+id;
  navigator.clipboard.writeText(url).then(()=>{
    const btn=document.getElementById('copy-link-btn');
    if(btn){const old=btn.textContent;btn.textContent='✅ הועתק!';setTimeout(()=>{btn.textContent=old;},2000);}
  });
}

function renderDetail(){
  const p=S.projects.find(x=>x.id===S.pid);if(!p){nav('projects');return;}
  const c=document.getElementById('content');
  const tasks=p.tasks||[];const done=tasks.filter(t=>t.done).length;
  const pct=tasks.length?Math.round(done/tasks.length*100):0;
  const grad=projGrad(p);
  const spHero={'active':'sp-active-hero','paused':'sp-paused-hero','done':'sp-done-hero'}[p.status]||'sp-active-hero';
  c.innerHTML=`
    <div class="proj-hero" style="background:${grad}">
      <div class="proj-hero-emoji">${logoHTML(p,92)}</div>
      <div class="proj-hero-name">${esc(p.name)}</div>
      <div class="proj-hero-desc">${esc(p.description||'')}</div>
      <div class="proj-hero-meta">
        <span class="status-pill ${spHero}">${sLabel(p.status)}</span>
        ${p.category?`<span style="font-size:.7rem;background:rgba(255,255,255,.15);color:rgba(255,255,255,.85);padding:3px 10px;border-radius:20px">📂 ${esc(p.category)}</span>`:''}
        <span style="font-size:.7rem;background:rgba(255,255,255,.15);color:rgba(255,255,255,.85);padding:3px 10px;border-radius:20px">✅ ${done}/${tasks.length}</span>
      </div>
      <div class="proj-hero-actions">
        <button onclick="nav('home')" class="hero-btn">← חזרה</button>
        <button onclick="openBrowser('${p.id}')" class="hero-btn" style="background:rgba(255,255,255,.25);font-weight:600">▶ פתח</button>
        <button onclick="switchTab('campaigns')" class="hero-btn" style="background:rgba(108,99,255,.35);font-weight:600">📡 פרסם</button>
        <button id="copy-link-btn" onclick="copyProjectLink('${p.id}')" class="hero-btn">🔗</button>
        <button onclick="openProjectModal('${p.id}')" class="hero-btn">✏️</button>
        <button onclick="confirmDelete(${esc(JSON.stringify('האפליקציה "'+p.name+'" תימחק לצמיתות.'))},()=>deleteProject('${p.id}'))" class="hero-btn danger">🗑️</button>
      </div>
    </div>
    <div class="tabs" id="detail-tabs" role="tablist">
      ${['overview','tasks','notes','contacts','campaigns'].map(t=>`<div class="tab${S.tab===t?' active':''}" role="tab" tabindex="0" aria-selected="${S.tab===t}" onclick="switchTab('${t}')">${tabLbl(t)}</div>`).join('')}
    </div>
    <div id="tab-body"></div>
  `;
  renderTab(S.tab);
}
function switchTab(t){
  S.tab=t;
  document.querySelectorAll('#detail-tabs .tab').forEach((el,i)=>{
    el.classList.toggle('active',['overview','tasks','notes','contacts','campaigns'][i]===t);
  });
  renderTab(t);
}
function renderTab(t){
  const body=document.getElementById('tab-body');if(!body)return;
  const p=S.projects.find(x=>x.id===S.pid);if(!p)return;
  ({overview:tabOverview,tasks:tabTasks,notes:tabNotes,contacts:tabContacts,campaigns:tabCampaigns}[t]||tabOverview)(p,body);
}
function tabLbl(t){return{overview:'📊 סקירה',tasks:'✅ משימות',notes:'📝 הערות',contacts:'👥 קשרים',campaigns:'🚀 קמפיינים'}[t]||t;}

function tabOverview(p,body){
  const tasks=p.tasks||[];const done=tasks.filter(t=>t.done).length;const pct=tasks.length?Math.round(done/tasks.length*100):0;
  body.innerHTML=`
  <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin-bottom:18px">
    ${[['✅',`${done}/${tasks.length}`,'משימות'],['📝',(p.notes||[]).length,'הערות'],['👥',(p.contacts||[]).length,'קשרים'],['🚀',(p.campaigns||[]).length,'קמפיינים']].map(([ic,v,lb])=>`
    <div class="card" style="text-align:center"><div style="font-size:1.5rem;margin-bottom:8px">${ic}</div><div style="font-family:'Space Grotesk',sans-serif;font-size:1.8rem;font-weight:700">${v}</div><div style="font-size:.72rem;color:var(--muted);margin-top:4px">${lb}</div></div>`).join('')}
  </div>
  ${tasks.filter(t=>!t.done).length>0?`<div class="card"><div class="card-header"><div class="card-title">⚡ משימות פתוחות</div><button class="btn btn-ghost btn-sm" onclick="switchTab('tasks')">הכל</button></div><div class="task-list">${tasks.filter(t=>!t.done).slice(0,4).map(t=>taskRow(t,p.id)).join('')}</div></div>`:''}
  ${(p.notes||[]).length>0?`<div class="card" style="margin-top:14px"><div class="card-header"><div class="card-title">📝 הערות אחרונות</div><button class="btn btn-ghost btn-sm" onclick="switchTab('notes')">הכל</button></div><div class="notes-grid">${(p.notes||[]).slice(0,2).map(n=>noteCard(n,p.id)).join('')}</div></div>`:''}
  `;
}

function tabTasks(p,body){
  const tasks=p.tasks||[];
  const open=tasks.filter(t=>!t.done);const closed=tasks.filter(t=>t.done);
  body.innerHTML=`
  <div class="add-row"><input class="input" id="qt-inp" placeholder="משימה חדשה מהירה..." onkeydown="if(event.key==='Enter')quickTask('${p.id}')"><button class="btn btn-primary btn-sm" onclick="openM('mod-task')">+</button></div>
  ${open.length>0?`<div class="task-list">${open.map(t=>taskRow(t,p.id)).join('')}</div>`:'<div style="color:var(--muted);font-size:.85rem;text-align:center;padding:20px">🎉 כל המשימות הושלמו!</div>'}
  ${closed.length>0?`<div class="section-head" style="margin-top:16px">הושלמו (${closed.length})</div><div class="task-list" style="opacity:.5">${closed.map(t=>taskRow(t,p.id)).join('')}</div>`:''}
  `;
}
function taskRow(t,pid){
  return`<div class="task-row">
    <div class="task-check${t.done?' done':''}" role="checkbox" tabindex="0" aria-checked="${!!t.done}" aria-label="סימון משימה כהושלמה" onclick="toggleTask('${pid}','${t.id}')">${t.done?'✓':''}</div>
    <div class="task-text${t.done?' done':''}" style="flex:1">${esc(t.text)}</div>
    ${t.due?`<span style="font-size:.68rem;color:var(--muted)">${new Date(t.due).toLocaleDateString('he-IL')}</span>`:''}
    <span class="pri-pill pri-${t.priority||'med'}">${priLbl(t.priority||'med')}</span>
    <button onclick="deleteTask('${pid}','${t.id}')" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:.8rem;padding:2px 6px">✕</button>
  </div>`;
}

function tabNotes(p,body){
  body.innerHTML=`
  <button class="btn btn-primary btn-sm" style="margin-bottom:14px" onclick="openM('mod-note')">+ הערה חדשה</button>
  ${(p.notes||[]).length>0?`<div class="notes-grid">${(p.notes||[]).map(n=>noteCard(n,p.id)).join('')}</div>`:'<div class="empty"><div class="empty-icon">📝</div><div class="empty-text">אין הערות עדיין</div></div>'}
  `;
}
function noteCard(n,pid){
  return`<div class="note-card">
    <button class="note-del" onclick="deleteNote('${pid}','${n.id}')">✕</button>
    <div class="note-title">${esc(n.title||'הערה')}</div>
    <div class="note-body">${esc(n.body)}</div>
    <div class="note-date">${new Date(n.createdAt).toLocaleDateString('he-IL')}</div>
  </div>`;
}

function tabContacts(p,body){
  body.innerHTML=`
  <button class="btn btn-primary btn-sm" style="margin-bottom:14px" onclick="openM('mod-contact')">+ איש קשר</button>
  ${(p.contacts||[]).length>0?`<div class="contacts-list">${(p.contacts||[]).map(ct=>contactRow(ct,p.id)).join('')}</div>`:'<div class="empty"><div class="empty-icon">👥</div><div class="empty-text">אין אנשי קשר עדיין</div></div>'}
  `;
}
function contactRow(ct,pid){
  return`<div class="contact-row">
    <div class="c-avatar">${esc((ct.name||'?')[0])}</div>
    <div class="c-info">
      <div class="c-name">${esc(ct.name)}</div>
      <div class="c-detail">${esc([ct.role,ct.phone,ct.email].filter(Boolean).join(' · '))}</div>
    </div>
    <div class="c-actions">
      ${ct.phone?`<a href="tel:${esc(ct.phone)}" class="btn btn-ghost btn-sm">📞</a>`:''}
      <button onclick="confirmDelete(${esc(JSON.stringify('למחוק את '+ct.name+'?'))},()=>deleteContact('${pid}','${ct.id}'))" class="btn btn-ghost btn-sm">✕</button>
    </div>
  </div>`;
}

function tabCampaigns(p,body){
  const platKeys=Object.keys(PLATS);
  const camps=S.posts.filter(x=>x.projectId===p.id);
  body.innerHTML=`
  <div class="qpub">
    <div class="qpub-title">פרסום עבור ${esc(p.name)}</div>
    <div class="form-group"><input class="input" id="qp-title-${p.id}" placeholder="כותרת (אופציונלי)..."></div>
    <div class="form-group"><textarea class="input" id="qp-text-${p.id}" placeholder="תוכן הפוסט..." style="min-height:80px"></textarea></div>
    <div class="qpub-chips">
      ${platKeys.map(k=>`<div class="qpub-chip" role="button" tabindex="0" data-plat="${k}" onclick="this.classList.toggle('selected')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.classList.toggle('selected')}">${PLATS[k].icon} ${PLATS[k].name}</div>`).join('')}
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <button class="btn btn-primary btn-sm" onclick="quickPublish('${p.id}')">פרסם</button>
      <input type="datetime-local" class="input btn-sm" id="qp-sched-${p.id}" style="max-width:220px;padding:5px 10px" title="תזמון (אופציונלי)">
      <button class="btn btn-ghost btn-sm" onclick="nav('social')">הגדרות מדיה</button>
    </div>
  </div>
  ${camps.length>0?`<div class="card"><div class="card-header"><div class="card-title">היסטוריה (${camps.length})</div></div><table class="posts-table"><thead><tr><th>כותרת</th><th>פלטפורמות</th><th>סטטוס</th></tr></thead><tbody>${camps.slice().reverse().map(postRow).join('')}</tbody></table></div>`:''}
  `;
}
function quickPublish(pid){
  const title=document.getElementById('qp-title-'+pid)?.value?.trim()||'';
  const text=document.getElementById('qp-text-'+pid)?.value?.trim()||'';
  if(!text){toast('נא להזין תוכן','error');return;}
  const platforms=[...document.querySelectorAll('.qpub-chip.selected')].map(el=>el.dataset.plat);
  if(!platforms.length){toast('בחרו פלטפורמה אחת לפחות','error');return;}
  const schedVal=document.getElementById('qp-sched-'+pid)?.value;
  const isLater=schedVal&&new Date(schedVal)>new Date();
  submitPost({id:uid(),title,text,platforms,status:isLater?'scheduled':'sending',scheduledAt:isLater?new Date(schedVal).getTime():null,projectId:pid,createdAt:Date.now()});
}

// ═══════════════════════════════════════════════════════════════
// SOCIAL MEDIA
// ═══════════════════════════════════════════════════════════════
function renderSocial(){
  const c=document.getElementById('content');
  const platKeys=Object.keys(PLATS);
  const tgOn=!!(S.conns.telegram&&S.conns.telegram.on&&S.conns.telegram.token&&S.conns.telegram.chat);
  c.innerHTML=`
  <div class="section-head">פלטפורמות</div>
  <div class="platforms-grid">
    ${platKeys.map(k=>{const pl=PLATS[k];const auto=k==='telegram'&&tgOn;return`
    <div class="plat-card${auto?' connected':''}">
      <div class="plat-icon">${pl.icon}</div>
      <div class="plat-name">${pl.name}</div>
      <div class="plat-status ${auto?'on':'off'}">${k==='telegram'?(auto?'✓ שליחה אוטומטית':'שיתוף בלחיצה'):pl.mode}</div>
      ${k==='telegram'?`<button class="plat-btn ${auto?'disconnect':'connect'}" onclick="openPlatModal('${k}')">${auto?'ערוך / נתק':'הגדרת שליחה אוטומטית'}</button>`:''}
    </div>`;}).join('')}
  </div>
  <p class="plat-note">Telegram נשלח ישירות מהדפדפן. בשאר הרשתות נפתח חלון שיתוף והטקסט מועתק אליכם, כי הן לא מאפשרות פרסום ישיר מדף אינטרנט.</p>
  <div class="pub-box">
    <div class="pub-title">פרסום תוכן</div>
    <div class="form-group"><label class="form-label" for="post-title">כותרת</label><input class="input" id="post-title" placeholder="כותרת הפוסט..."></div>
    <div class="form-group"><label class="form-label" for="post-text">טקסט</label><textarea class="input" id="post-text" placeholder="תוכן הפוסט..." style="min-height:90px"></textarea></div>
    <div class="form-group"><label class="form-label" for="post-proj">אפליקציה (אופציונלי, הקישור שלה יצורף)</label>
      <select class="input" id="post-proj"><option value="">—</option>${S.projects.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
    </div>
    <div class="form-group"><label class="form-label">פלטפורמות</label>
      <div class="plat-chips">${platKeys.map(k=>`<div class="plat-chip" role="button" tabindex="0" data-plat="${k}" onclick="toggleChip(this,'${k}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggleChip(this,'${k}')}">${PLATS[k].icon} ${PLATS[k].name}</div>`).join('')}</div>
    </div>
    <div class="sched-row">
      <label><input type="checkbox" id="sched-cb" onchange="document.getElementById('sched-dt').style.display=this.checked?'':'none'"> תזמון לתאריך</label>
      <input class="input" id="sched-dt" type="datetime-local" style="display:none;max-width:230px">
    </div>
    <button class="btn btn-primary" onclick="publishPost()">פרסם</button>
  </div>
  ${S.posts.length>0?`<div class="card" style="margin-top:20px"><div class="card-header"><div class="card-title">היסטוריית פוסטים</div></div>${postsTableHTML('all',20)}</div>`:''}
  `;
}

function toggleChip(el,k){el.classList.toggle('selected');}
function openPlatModal(k){
  const pl=PLATS[k];if(!pl.fields)return;const conn=S.conns[k]||{};
  document.getElementById('plat-modal-title').innerHTML=`${pl.icon} ${esc(pl.name)}`;
  document.getElementById('plat-modal-body').innerHTML=`
    ${pl.fields.map(f=>`<div class="form-group"><label class="form-label" for="plat-f-${f.id}">${f.label}</label><input class="input" id="plat-f-${f.id}" type="${f.type}" placeholder="${f.type==='password'&&conn[f.id]?'•••• שמור. ריק = ללא שינוי':f.ph}" value="${f.type==='password'?'':esc(conn[f.id]||'')}" dir="ltr" autocomplete="off"></div>`).join('')}
    <p class="plat-note">המפתח נשמר רק בדפדפן הזה ונשלח רק אל Telegram. הוסיפו את הבוט כמנהל בערוץ או בקבוצה.</p>
    <div class="modal-foot">
      ${conn.on?`<button class="btn btn-danger" onclick="disconnectPlat('${k}')">נתק</button>`:''}
      <button class="btn btn-ghost" onclick="closeM('mod-platform')">ביטול</button>
      <button class="btn btn-primary" onclick="connectPlat('${k}')">שמור</button>
    </div>
  `;
  openM('mod-platform');
}
function connectPlat(k){
  const pl=PLATS[k];const data={on:true};
  pl.fields.forEach(f=>{let v=document.getElementById('plat-f-'+f.id).value.trim();if(!v&&f.type==='password'&&S.conns[k]&&S.conns[k][f.id])v=S.conns[k][f.id];data[f.id]=v;});
  if(k==='telegram'&&!/^\d+:[\w-]+$/.test(data.token||'')){toast('ה-Bot Token לא תקין','error');return;}
  if(k==='telegram'&&!data.chat){toast('חסר Chat ID או שם ערוץ','error');return;}
  S.conns[k]=data;save();closeM('mod-platform');renderSocial();toast('✓ '+pl.name+' הוגדר','success');
}
function disconnectPlat(k){
  S.conns[k]={on:false};save();closeM('mod-platform');renderSocial();toast(PLATS[k].name+' נותק');
}

// ── publishing engine ──
function postText(post){
  const p=S.projects.find(x=>x.id===post.projectId);
  const u=p&&/^https?:/i.test(p.url||'')?p.url:'';
  return[post.title,post.text,u].filter(Boolean).join('\n\n');
}
function shareUrl(k,post){
  const p=S.projects.find(x=>x.id===post.projectId);
  const link=p&&/^https?:/i.test(p.url||'')?p.url:location.origin;
  const t=encodeURIComponent(postText(post));
  return({
    facebook:'https://www.facebook.com/sharer/sharer.php?u='+encodeURIComponent(link),
    whatsapp:'https://wa.me/?text='+t,
    telegram:'https://t.me/share/url?url='+encodeURIComponent(link)+'&text='+t,
    instagram:'https://www.instagram.com/',
    tiktok:'https://www.tiktok.com/upload',
    youtube:'https://studio.youtube.com/'
  })[k];
}
async function sendTelegram(post){
  const c=S.conns.telegram||{};
  if(!c.on||!c.token||!c.chat)return'ready';
  try{
    const r=await fetch('https://api.telegram.org/bot'+c.token+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:c.chat,text:postText(post)})});
    const j=await r.json();
    if(j.ok)return'sent';
    post.errors.telegram=j.description||'שגיאה לא ידועה';return'failed';
  }catch(e){post.errors.telegram='אין חיבור ל-Telegram מהדפדפן הזה';return'failed';}
}
async function dispatchPost(post){
  post.results={};post.errors={};
  for(const k of post.platforms){post.results[k]=k==='telegram'?await sendTelegram(post):'ready';}
  const v=Object.values(post.results);
  post.status=v.includes('failed')?'failed':v.includes('ready')?'ready':'sent';
  save();
}
let _publishing=false;
async function submitPost(post){
  if(_publishing){toast('שליחה קודמת עדיין בעיצומה','error');return;}
  _publishing=true;
  try{await _submitPost(post);}finally{_publishing=false;}
}
async function _submitPost(post){
  S.posts.push(post);save();
  if(post.status==='scheduled'){toast('הפוסט תוזמן. הוא יישלח כשה-CRM פתוח בזמן היעד','success');refreshPosts();return;}
  toast('שולח...');
  await dispatchPost(post);
  refreshPosts();
  if(post.status==='ready')openShare(post.id);
  else if(post.status==='sent')toast('הפוסט נשלח','success');
  else toast('השליחה נכשלה: '+Object.values(post.errors).join(', '),'error');
}
function refreshPosts(){
  if(S.view==='social')renderSocial();
  else if(S.view==='detail')renderTab('campaigns');
  else if(S.view==='dashboard')renderDash();
}
function publishPost(){
  const title=document.getElementById('post-title')?.value?.trim()||'';
  const text=document.getElementById('post-text')?.value?.trim()||'';
  if(!text){toast('נא להזין תוכן','error');return;}
  const platforms=[...document.querySelectorAll('.plat-chip.selected')].map(el=>el.dataset.plat);
  if(!platforms.length){toast('בחרו פלטפורמה אחת לפחות','error');return;}
  const sched=document.getElementById('sched-cb')?.checked?document.getElementById('sched-dt')?.value:null;
  const isLater=sched&&new Date(sched)>new Date();
  const projectId=document.getElementById('post-proj')?.value||null;
  submitPost({id:uid(),title,text,platforms,status:isLater?'scheduled':'sending',scheduledAt:isLater?new Date(sched).getTime():null,projectId,createdAt:Date.now()});
}
function openShare(id){
  const post=S.posts.find(x=>x.id===id);if(!post)return;
  const rows=post.platforms.filter(k=>(post.results||{})[k]==='ready').map(k=>`<div class="share-row"><div class="share-name">${PLATS[k].icon} ${esc(PLATS[k].name)}</div><div class="share-act"><button class="btn btn-ghost btn-sm" onclick="copyPostText('${post.id}')">העתק טקסט</button><a class="btn btn-primary btn-sm" href="${esc(shareUrl(k,post))}" target="_blank" rel="noopener" onclick="copyPostText('${post.id}',true)">פתח ושתף</a></div></div>`).join('');
  document.getElementById('share-body').innerHTML=`<p class="plat-note" style="margin-top:0">הטקסט מועתק אוטומטית כשפותחים. הדביקו אותו ברשת שנפתחת.</p>${rows||'<div class="empty-text">אין פלטפורמות שממתינות לשיתוף</div>'}<div class="modal-foot"><button class="btn btn-ghost" onclick="closeM('mod-share')">סגור</button></div>`;
  openM('mod-share');
}
async function copyPostText(id,quiet){
  const post=S.posts.find(x=>x.id===id);if(!post)return;
  try{await navigator.clipboard.writeText(postText(post));if(!quiet)toast('הטקסט הועתק','success');}
  catch(e){if(!quiet)toast('ההעתקה נחסמה. סמנו והעתיקו ידנית','error');}
}
let _ticking=false;
async function tickScheduled(){
  if(_ticking)return;_ticking=true;
  try{
    let changed=false,fresh=null;
    try{fresh=JSON.parse(localStorage.getItem(SK)||'null');}catch(e){}
    const freshStatus=id=>{const q=_isObj(fresh)&&Array.isArray(fresh.posts)?fresh.posts.find(y=>y&&y.id===id):null;return q?q.status:'scheduled';};
    const due=S.posts.filter(x=>x.status==='scheduled'&&x.scheduledAt&&x.scheduledAt<=Date.now());
    for(const post of due){
      const fs=freshStatus(post.id);
      if(fs!=='scheduled'){post.status=fs;changed=true;continue;}
      if(Date.now()-post.scheduledAt>6*3600e3){post.status='missed';save();changed=true;toast('פוסט מתוזמן הוחמץ: ה-CRM היה סגור בזמן היעד','error');continue;}
      post.status='sending';save();await dispatchPost(post);changed=true;
      toast(post.status==='ready'?'פוסט מתוזמן מוכן לשיתוף בהיסטוריה':post.status==='sent'?'פוסט מתוזמן נשלח':'פוסט מתוזמן נכשל',post.status==='failed'?'error':'success');
    }
    if(changed)refreshPosts();
  }finally{_ticking=false;}
}
function statusLbl(s){return{sent:'נשלח',scheduled:'מתוזמן',sending:'שולח',ready:'מוכן לשיתוף',draft:'טיוטה',failed:'נכשל',missed:'הוחמץ'}[s]||s;}
function statusCls(s){return{sent:'pp-sent',scheduled:'pp-sched',sending:'pp-sched',ready:'pp-sched',draft:'pp-draft',failed:'pp-fail',missed:'pp-fail'}[s]||'pp-draft';}
function postsTableHTML(filter,limit){
  let list=filter==='all'?S.posts:S.posts.filter(x=>x.projectId===filter);
  list=list.slice(-limit).reverse();
  if(!list.length)return'<div style="color:var(--muted);padding:14px;font-size:.85rem">אין פוסטים</div>';
  return`<table class="posts-table"><thead><tr><th>כותרת</th><th>פלטפורמות</th><th>סטטוס</th></tr></thead><tbody>${list.map(postRow).join('')}</tbody></table>`;
}
function postRow(p){
  const pill=p.status==='ready'?`<button class="post-pill pp-sched" style="border:none;cursor:pointer" onclick="openShare('${p.id}')">מוכן לשיתוף ›</button>`
    :`<span class="post-pill ${statusCls(p.status)}"${p.status==='failed'&&p.errors?` title="${esc(Object.values(p.errors).join(', '))}"`:''}>${statusLbl(p.status)}</span>`;
  return`<tr><td>${esc(p.title||(p.text||'').slice(0,30)||'—')}</td><td><div class="post-plats">${(p.platforms||[]).map(k=>PLATS[k]?PLATS[k].icon:'').join('')}</div></td><td>${pill}</td></tr>`;
}
// ═══════════════════════════════════════════════════════════════
// PROJECT CRUD
// ═══════════════════════════════════════════════════════════════
let _openProjectModal_id=null;
function openProjectModal(id){
  _editPid=id||null;
  document.getElementById('mod-proj-title').textContent=id?'ערוך פרוייקט':'פרוייקט חדש';
  const p=id?S.projects.find(x=>x.id===id):null;
  document.getElementById('pf-emoji').value=p?.emoji||'';
  document.getElementById('pf-name').value=p?.name||'';
  document.getElementById('pf-desc').value=p?.description||'';
  document.getElementById('pf-url').value=p?.url||'';
  document.getElementById('pf-status').value=p?.status||'active';
  document.getElementById('pf-cat').value=p?.category||'';
  openM('mod-project');
}
function saveProject(){
  const name=document.getElementById('pf-name').value.trim();if(!name){toast('שם חובה','error');return;}
  const rawUrl=document.getElementById('pf-url').value.trim();
  const pfUrl=safeUrl(rawUrl);
  if(rawUrl&&!pfUrl){toast('כתובת לא תקינה. נדרשת כתובת שמתחילה ב-https://','error');return;}
  if(_editPid){
    const p=S.projects.find(x=>x.id===_editPid);if(p){
      p.name=name;p.emoji=document.getElementById('pf-emoji').value||p.emoji;
      p.description=document.getElementById('pf-desc').value;
      p.url=pfUrl;
      p.status=document.getElementById('pf-status').value;
      p.category=document.getElementById('pf-cat').value;
    }
  }else{
    S.projects.push({id:uid(),name,emoji:document.getElementById('pf-emoji').value||'📁',description:document.getElementById('pf-desc').value,url:pfUrl,status:document.getElementById('pf-status').value,category:document.getElementById('pf-cat').value,tasks:[],notes:[],contacts:[],campaigns:[],createdAt:Date.now()});
  }
  save();closeM('mod-project');
  if(S.view==='detail')renderDetail();else renderProjects();
  toast('✓ פרוייקט נשמר','success');
}

// ═══════════════════════════════════════════════════════════════
// INTERNAL BROWSER
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// APP REGISTRY · LOGOS · LAUNCHER
// ═══════════════════════════════════════════════════════════════
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const REG={
  'seed-bi':  {name:'ביונד אינטימה',en:'BYOND INTIMA',tag:'חוויות זוגיות מודרכות',desc:'מארזי ערבים לזוגות עם מלווה דיגיטלי, משחקים ויועץ AI. החנות והאזור האישי של הזוג.',url:'https://byondintima-d1d4e.web.app/',g:['#3A1712','#0A0809'],ac:'#C9A66B'},
  'seed-cm':  {name:'ClinicMate',en:'CLINICMATE',tag:'ניהול קליניקה חכם',desc:'מערכת למטפלים: תיקי מטופלים, יומן פגישות, הוצאות וקבלות.',url:'https://clinicmate.co.il/',embed:false,g:['#0F766E','#1E3A8A'],ac:'#2DD4BF'},
  'seed-pb':  {name:'פרחי באך',en:'BACH FLOWERS',tag:'מצאו את הפרח שלכם',desc:'38 פרחי באך ופרח החירום: אבחון עצמי, תערובת אישית ויומן מעקב יומי.',url:'https://bach-flowers-site.vercel.app/',g:['#C2577A','#5B3A86'],ac:'#F4A8C0'},
  'seed-kb':  {name:'כדור בדולח',en:'CRYSTAL BALL',tag:'שאלו את הכדור',desc:'כדור בדולח אינטראקטיבי ועולם של קריאות: קלפים, מזלות, כף יד, אסטרולוגיה סינית, קפה, חלומות, אי צ׳ינג ונומרולוגיה.',url:'https://kadur-habdolach.vercel.app/',g:['#3B1D8A','#07051A'],ac:'#A78BFA'},
  'seed-game':{name:'ערב משחקים',en:'GAME NIGHT',tag:'משחקים לחברים ולזוגות',desc:'טריוויה, זיהוי שירים, פוקר ובינגו ראש בראש, מסלול שלבים, מטבעות, רמות, אווטארים תלת־ממדיים ופאנל ניהול.',url:'https://erev-mischakim-jfkpt.web.app/',embed:false,g:['#EA580C','#9D174D'],ac:'#FDBA74'},
  'seed-dror':{name:'אצל דרור',en:'ETZEL DROR',tag:'מנות מיוחדות משף דרור',desc:'אתר המותג של שף דרור: בשר, רטבים וסלטים, בישול ארוך, תבשילים ודברים מיוחדים. אתר טיפוגרפי עם תפריט, גלריה, מאמרים וטופס יצירת קשר.',url:'https://claude.ai/artifact/VeYn1FfsdYR9ssQZbc9j2D',embed:false,g:['#96593B','#2B2622'],ac:'#E8C9AE'}
};
const _petals=[0,1,2,3,4,5,6,7].map(i=>`<ellipse cx="0" cy="-12.5" rx="5.6" ry="11" fill="#fff" fill-opacity="${i%2?'.72':'.92'}" transform="rotate(${i*45})"/>`).join('');
const LOGOS={
  'seed-bi':'<defs><linearGradient id="lbf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F4E4BE"/><stop offset=".45" stop-color="#C9A66B"/><stop offset="1" stop-color="#9C7742"/></linearGradient><radialGradient id="lbg" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="#3A1712"/><stop offset="1" stop-color="#0A0809"/></radialGradient></defs><rect width="64" height="64" fill="url(#lbg)"/><rect x="5.5" y="5.5" width="53" height="53" rx="10" fill="none" stroke="url(#lbf)" stroke-opacity=".55"/><text x="32" y="45" text-anchor="middle" font-family="Georgia,\'Times New Roman\',serif" font-size="38" fill="url(#lbf)">B</text>',
  'seed-cm':'<defs><linearGradient id="lcg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14B8A6"/><stop offset="1" stop-color="#2563EB"/></linearGradient></defs><rect width="64" height="64" fill="url(#lcg)"/><path d="M43 23A15 15 0 1 0 43 41" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M31 25v14M24 32h14" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
  'seed-pb':'<defs><linearGradient id="lpg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F0A6BC"/><stop offset="1" stop-color="#8E63B5"/></linearGradient></defs><rect width="64" height="64" fill="url(#lpg)"/><g transform="translate(32 32)">'+_petals+'<circle r="5.6" fill="#F7D774"/><circle r="5.6" fill="none" stroke="#C9962B" stroke-width="1.2"/></g>',
  'seed-kb':'<defs><radialGradient id="lkb" cx=".5" cy=".3" r=".9"><stop offset="0" stop-color="#2E1F6B"/><stop offset="1" stop-color="#07051A"/></radialGradient><radialGradient id="lks" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#E9D5FF"/><stop offset=".45" stop-color="#8B5CF6"/><stop offset="1" stop-color="#3B0764"/></radialGradient></defs><rect width="64" height="64" fill="url(#lkb)"/><path d="M19 52q13-7 26 0l-2 4H21z" fill="#E6C27A"/><circle cx="32" cy="30" r="17" fill="url(#lks)"/><ellipse cx="25.5" cy="21.5" rx="5.5" ry="3" fill="#fff" fill-opacity=".55" transform="rotate(-32 25.5 21.5)"/><path d="M38.5 27l1.5 3.8 3.8 1.5-3.8 1.5-1.5 3.8-1.5-3.8-3.8-1.5 3.8-1.5z" fill="#E6C27A"/>',
  'seed-game':'<defs><linearGradient id="lgg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FB923C"/><stop offset="1" stop-color="#DB2777"/></linearGradient></defs><rect width="64" height="64" fill="url(#lgg)"/><g transform="rotate(-12 32 32)"><rect x="15" y="15" width="34" height="34" rx="9" fill="#fff"/><g fill="#DB2777"><circle cx="24" cy="24" r="3.2"/><circle cx="40" cy="24" r="3.2"/><circle cx="32" cy="32" r="3.2"/><circle cx="24" cy="40" r="3.2"/><circle cx="40" cy="40" r="3.2"/></g></g>',
  'seed-dror':'<defs><linearGradient id="ldg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#E8D7C7"/><stop offset=".5" stop-color="#C98B5E"/><stop offset="1" stop-color="#7A472E"/></linearGradient><radialGradient id="ldbg" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="#3A2A1F"/><stop offset="1" stop-color="#140E0A"/></radialGradient></defs><rect width="64" height="64" fill="url(#ldbg)"/><rect x="5.5" y="5.5" width="53" height="53" rx="10" fill="none" stroke="url(#ldg)" stroke-opacity=".55"/><text x="32" y="45" text-anchor="middle" font-family="Georgia,\'Times New Roman\',serif" font-size="34" fill="url(#ldg)">ד</text>'
};
function logoHTML(p,s){
  s=s||48;
  if(LOGOS[p.id])return`<span class="logo" style="--s:${s}px"><svg viewBox="0 0 64 64" aria-hidden="true">${LOGOS[p.id]}</svg></span>`;
  return`<span class="logo fb" style="--s:${s}px;background:${projGrad(p)}">${esc(p.emoji||'📁')}</span>`;
}
const DEP={live:{l:'באוויר',c:'good'},host:{l:'מתארח ב-CRM',c:'info'},dev:{l:'בפיתוח',c:'warn'},pend:{l:'ממתין לדומיין',c:'warn'}};
function depKey(p){
  if(!p.url)return'pend';
  const r=REG[p.id];if(r&&r.deploy)return r.deploy;
  return /^https?:/i.test(p.url)?'live':'host';
}
function depHTML(p){const d=DEP[depKey(p)];return`<span class="dep dep-${d.c}">${d.l}</span>`;}
function hostLabel(url){
  if(!url)return'לא הוגדרה כתובת';
  if(/^https?:/i.test(url)){try{return new URL(url).host;}catch(e){return url;}}
  return location.host+'/'+url.replace(/\/$/,'');
}
function projTag(p){return(REG[p.id]||{}).tag||p.category||'';}
function projEn(p){return(REG[p.id]||{}).en||'';}
function projG(p){const r=REG[p.id];return r?r.g:PALETTES[projPalIdx(p)];}
const IC={
  play:'<svg class="ico fill" viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
  more:'<svg class="ico" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  cog:'<svg class="ico" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
  pub:'<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/></svg>'
};
function gv(p){const g=projG(p);const r=REG[p.id];return`--g1:${g[0]};--g2:${g[1]};--ac:${r?r.ac:g[0]}`;}

function renderHome(){
  const c=document.getElementById('content');
  const list=S.projects;
  if(!list.length){renderProjects();return;}
  const feat=list.find(p=>p.id===S.featured)||list.find(p=>p.id===(S.recent||[])[0])||list[0];
  const recent=(S.recent||[]).map(id=>list.find(p=>p.id===id)).filter(Boolean);
  const live=list.filter(p=>depKey(p)==='live'||depKey(p)==='host').length;
  c.innerHTML=`
  <div class="home-hd"><div class="hh-kicker">${live} מתוך ${list.length} אפליקציות פעילות</div><h2>מה פותחים עכשיו?</h2></div>
  ${heroHTML(feat,list)}
  ${recent.length>1?`<div class="rail-head"><h3>המשך מאיפה שעצרת</h3><span>נפתחו לאחרונה</span></div><div class="rail">${recent.map(posterHTML).join('')}</div>`:''}
  <div class="rail-head"><h3>האפליקציות שלי</h3><span>${list.length} אפליקציות</span></div>
  <div class="rail">${list.map(posterHTML).join('')}</div>
  <div class="rail-head"><h3>חדר בקרה</h3><span>מצב פריסה</span></div>
  <div class="ctl">${list.map(ctlRow).join('')}</div>`;
}
function heroHTML(p,list){
  return`<section class="hero-stage" style="${gv(p)}" aria-label="${esc(p.name)}">
    <div class="hs-glow"></div>
    <div class="hs-top">${depHTML(p)}<span class="hs-en">${esc(projEn(p))}</span></div>
    <div class="hs-logo">${logoHTML(p,84)}</div>
    <h1>${esc(p.name)}</h1>
    <div class="hs-tag">${esc(projTag(p))}</div>
    <div class="hs-desc">${esc(p.description||'')}</div>
    <div class="hs-actions">
      <button class="hs-play" onclick="openBrowser('${p.id}')">${IC.play} פתח</button>
      <button class="hs-sec" onclick="openProject('${p.id}')">${IC.cog} ניהול</button>
      <button class="hs-sec" onclick="S.tab='campaigns';openProject('${p.id}');switchTab('campaigns')">${IC.pub} פרסום</button>
    </div>
    <div class="hs-dots">${list.map(x=>`<button class="hs-dot${x.id===p.id?' on':''}" aria-label="${esc(x.name)}" onclick="setFeatured('${x.id}')"></button>`).join('')}</div>
  </section>`;
}
function posterHTML(p){
  return`<div class="poster" style="${gv(p)}" tabindex="0" role="button" aria-label="פתח את ${esc(p.name)}" onclick="openBrowser('${p.id}')" onkeydown="if(event.key==='Enter')openBrowser('${p.id}')">
    <button class="po-more" aria-label="ניהול ${esc(p.name)}" onclick="event.stopPropagation();openProject('${p.id}')">${IC.more}</button>
    <div class="po-logo">${logoHTML(p,64)}</div>
    <div class="po-info"><div class="po-name">${esc(p.name)}</div>${depHTML(p)}</div>
  </div>`;
}
function ctlRow(p){
  return`<div class="ctl-row">
    ${logoHTML(p,42)}
    <div class="ctl-info"><div class="ctl-name">${esc(p.name)}</div><div class="ctl-host">${esc(hostLabel(p.url))}</div>${depHTML(p)}</div>
    <div class="ctl-act">
      <button class="ctl-btn" aria-label="ניהול" onclick="openProject('${p.id}')">${IC.cog}</button>
      <button class="ctl-btn go" aria-label="פתח" onclick="openBrowser('${p.id}')">${IC.play}</button>
    </div>
  </div>`;
}
function setFeatured(id){S.featured=id;save();renderHome();}

// ═══════════════════════════════════════════════════════════════
// APP PLAYER (internal browser)
// ═══════════════════════════════════════════════════════════════
let _browserPid=null,_hintTimer=null;
function openBrowser(pid){
  _browserPid=pid;
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  if(p.url&&(!safeUrl(p.url)||!absUrl(p.url))){toast('כתובת האפליקציה לא תקינה. ערכו אותה במסך הניהול.','error');return;}
  const player=document.getElementById('app-browser');
  const frame=document.getElementById('browser-frame');
  const noUrl=document.getElementById('browser-no-url');
  const loading=document.getElementById('pl-loading');
  const hint=document.getElementById('pl-hint');
  const g=projG(p);
  player.style.setProperty('--g1',g[0]);player.style.setProperty('--g2',g[1]);
  document.getElementById('pl-logo').innerHTML=logoHTML(p,34);
  document.getElementById('pl-name').textContent=p.name;
  document.getElementById('pl-load-logo').innerHTML=logoHTML(p,88);
  document.getElementById('pl-load-name').textContent=p.name;
  document.getElementById('browser-url-lbl').textContent=hostLabel(p.url);
  const ext=document.getElementById('browser-ext-link');
  clearTimeout(_hintTimer);hint.classList.remove('show');
  player.classList.remove('hidden');
  document.body.style.overflow='hidden';
  S.recent=[pid].concat((S.recent||[]).filter(x=>x!==pid)).slice(0,6);S.featured=pid;save();
  const ne=document.getElementById('pl-noembed');ne.classList.add('hidden');
  if(p.url&&(REG[p.id]||{}).embed===false){
    const abs=new URL(p.url,location.href).href;
    ext.href=abs;ext.hidden=false;
    frame.onload=null;frame.src='about:blank';frame.style.visibility='hidden';
    noUrl.classList.add('hidden');loading.classList.add('done');
    document.getElementById('pl-ne-logo').innerHTML=logoHTML(p,88);
    document.getElementById('pl-ne-name').textContent=p.name;
    document.getElementById('pl-ne-link').href=abs;
    ne.classList.remove('hidden');
    return;
  }
  if(p.url){
    const abs=new URL(p.url,location.href).href;
    ext.href=abs;ext.hidden=false;document.getElementById('pl-hint-link').href=abs;
    noUrl.classList.add('hidden');loading.classList.remove('done');
    frame.style.visibility='';
    frame.onload=()=>{clearTimeout(_hintTimer);loading.classList.add('done');};
    // אפליקציה באותו מקור כמו ה-CRM לא מקבלת allow-same-origin, כדי שלא תוכל להסיר את ה-sandbox ולקרוא את הנתונים.
    let sameOrigin=false;try{sameOrigin=new URL(abs).origin===location.origin;}catch(e){}
    frame.setAttribute('sandbox',sameOrigin?'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-modals':'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-modals');
    frame.src=abs;
    if(/^https?:/i.test(p.url))_hintTimer=setTimeout(()=>hint.classList.add('show'),4500);
  }else{
    ext.hidden=true;frame.src='about:blank';frame.style.visibility='hidden';
    loading.classList.add('done');
    document.getElementById('no-url-msg').textContent='הוסיפו את הדומיין של '+p.name+' והוא ייפתח כאן';
    noUrl.classList.remove('hidden');
    const inp=document.getElementById('browser-url-inp');inp.value='';
  }
}
function closeBrowser(){
  clearTimeout(_hintTimer);
  document.getElementById('app-browser').classList.add('hidden');
  const f=document.getElementById('browser-frame');f.onload=null;f.src='about:blank';
  document.body.style.overflow='';
  if(S.view==='home')renderHome();
}
function saveBrowserUrl(){
  let url=document.getElementById('browser-url-inp').value.trim();
  if(!url){toast('הכנס URL תקין','error');return;}
  if(!/^https?:\/\//i.test(url)&&/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(url))url='https://'+url;
  url=safeUrl(url);
  if(!url||!absUrl(url)){toast('הכתובת לא תקינה','error');return;}
  const p=S.projects.find(x=>x.id===_browserPid);
  if(p){p.url=url;save();toast('✓ הכתובת נשמרה','success');}
  openBrowser(_browserPid);
}
function deleteProject(id){
  S.projects=S.projects.filter(x=>x.id!==id);S.recent=(S.recent||[]).filter(x=>x!==id);if(S.featured===id)S.featured=null;save();nav('home');toast('פרוייקט נמחק');
}

// ═══════════════════════════════════════════════════════════════
// TASK / NOTE / CONTACT CRUD
// ═══════════════════════════════════════════════════════════════
function saveTask(){
  const text=document.getElementById('tf-text').value.trim();if(!text){toast('חסר תיאור','error');return;}
  const p=S.projects.find(x=>x.id===S.pid);if(!p)return;
  p.tasks.push({id:uid(),text,done:false,priority:document.getElementById('tf-pri').value,due:document.getElementById('tf-due').value,notes:document.getElementById('tf-notes').value,createdAt:Date.now()});
  save();closeM('mod-task');renderTab('tasks');toast('✓ משימה נוספה','success');
}
function quickTask(pid){
  const inp=document.getElementById('qt-inp');if(!inp)return;
  const text=inp.value.trim();if(!text)return;
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  p.tasks.push({id:uid(),text,done:false,priority:'med',createdAt:Date.now()});
  save();inp.value='';renderTab('tasks');
}
function toggleTask(pid,tid){
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  const t=p.tasks.find(x=>x.id===tid);if(!t)return;
  t.done=!t.done;save();renderTab('tasks');
}
function deleteTask(pid,tid){
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  p.tasks=p.tasks.filter(x=>x.id!==tid);save();renderTab('tasks');
}
function saveNote(){
  const body=document.getElementById('nf-body').value.trim();if(!body){toast('חסר תוכן','error');return;}
  const p=S.projects.find(x=>x.id===S.pid);if(!p)return;
  p.notes.push({id:uid(),title:document.getElementById('nf-title').value,body,createdAt:Date.now()});
  save();closeM('mod-note');renderTab('notes');toast('✓ הערה נשמרה','success');
}
function deleteNote(pid,nid){
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  p.notes=p.notes.filter(x=>x.id!==nid);save();renderTab('notes');
}
function saveContact(){
  const name=document.getElementById('cf-name').value.trim();if(!name){toast('שם חובה','error');return;}
  const p=S.projects.find(x=>x.id===S.pid);if(!p)return;
  p.contacts.push({id:uid(),name,role:document.getElementById('cf-role').value,phone:document.getElementById('cf-phone').value,email:document.getElementById('cf-email').value,createdAt:Date.now()});
  save();closeM('mod-contact');renderTab('contacts');toast('✓ איש קשר נוסף','success');
}
function deleteContact(pid,cid){
  const p=S.projects.find(x=>x.id===pid);if(!p)return;
  p.contacts=p.contacts.filter(x=>x.id!==cid);save();renderTab('contacts');
}

// ═══════════════════════════════════════════════════════════════
// MODALS / UTILS
// ═══════════════════════════════════════════════════════════════
let _lastFocus=null;
function openM(id){
  const el=document.getElementById(id);
  _lastFocus=document.activeElement;
  el.classList.remove('hidden');
  setTimeout(()=>{const f=el.querySelector('input:not([type=hidden]),textarea,select,button');if(f)f.focus();},0);
}
function closeM(id){
  document.getElementById(id).classList.add('hidden');
  if(_lastFocus&&_lastFocus.focus&&document.contains(_lastFocus))_lastFocus.focus();
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Tab')return;
  const o=[...document.querySelectorAll('.overlay:not(.hidden)')].pop();if(!o)return;
  const f=[...o.querySelectorAll('a[href],button:not([disabled]),input:not([type=hidden]):not([disabled]),select,textarea,[tabindex="0"]')].filter(x=>x.offsetParent!==null);
  if(!f.length)return;
  const first=f[0],last=f[f.length-1];
  if(!o.contains(document.activeElement)){e.preventDefault();first.focus();}
  else if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
});
document.addEventListener('keydown',e=>{
  const t=e.target;
  if((e.key==='Enter'||e.key===' ')&&t&&t.matches&&t.matches('[role=button],[role=tab],[role=checkbox]')&&!t.matches('button,a,input,select,textarea,.bn-item')){e.preventDefault();t.click();}
});
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.classList&&e.target.classList.contains('bn-item')){e.preventDefault();e.target.click();}if(e.key==='Escape'){const o=document.querySelectorAll('.overlay:not(.hidden)');if(o.length)o.forEach(el=>el.classList.add('hidden'));else if(!document.getElementById('app-browser').classList.contains('hidden'))closeBrowser();}});
document.querySelectorAll('.overlay').forEach(el=>el.addEventListener('click',e=>{if(e.target===el)el.classList.add('hidden');}));

function confirmDelete(msg,cb){
  document.getElementById('confirm-msg').textContent=msg;
  const ok=document.getElementById('confirm-ok');
  ok.onclick=()=>{closeM('mod-confirm');cb();};
  openM('mod-confirm');
}

function toast(msg,type='info'){
  if(type==='success'&&!_saveOk){msg='לא נשמר: אחסון הדפדפן מלא או חסום';type='error';}
  const t=document.createElement('div');
  t.className='toast'+(type==='success'?' success':type==='error'?' error':'');
  t.innerHTML=`<span>${esc(msg)}</span>`;
  document.getElementById('toasts').appendChild(t);
  setTimeout(()=>t.remove(),3200);
}

// iOS reads theme-color for the status-bar strip. The manual theme toggle can disagree
// with the OS setting, so point both media-scoped metas at the effective theme.
function syncThemeColor(){
  const t=document.documentElement.dataset.theme
    ||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  const c=t==='dark'?'#0a0b16':'#f1f3fa';
  document.querySelectorAll('meta[name="theme-color"]').forEach(m=>{m.content=c;});
}

function toggleTheme(){
  const el=document.documentElement;
  const cur=el.dataset.theme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  const nx=cur==='dark'?'light':'dark';
  el.dataset.theme=nx;
  try{localStorage.setItem('crm_theme',nx);}catch(e){}
  syncThemeColor();
}

function globalSearch(q){
  if(!q){render();return;}
  const lo=q.toLowerCase();
  const res=S.projects.filter(p=>p.name.toLowerCase().includes(lo)||p.description?.toLowerCase().includes(lo));
  const c=document.getElementById('content');
  if(S.view!=='projects'){S.view='projects';syncNav();syncTopbar();}
  c.innerHTML=`<div class="projects-grid">${res.length?res.map(projCard).join(''):'<div style="grid-column:1/-1;padding:40px;text-align:center;color:var(--muted)">לא נמצאו פרוייקטים</div>'}</div>`;
}

// Helpers
function uid(){return Math.random().toString(36).slice(2)+Date.now().toString(36);}
function sLabel(s){return{active:'פעיל',paused:'מושהה',done:'הושלם'}[s]||s;}
function priLbl(p){return{high:'גבוה',med:'בינוני',low:'נמוך'}[p]||'—';}

// ═══════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════
load();
// Migrate existing projects: stable IDs, real names, real URLs
const _OLD_NAMES={'ביונד אינטימה':'seed-bi','קליניקמייט':'seed-cm','ClinicMate':'seed-cm','פרחי באך':'seed-pb','כדור בדולח':'seed-kb','אפליקציית משחקים':'seed-game','ערב משחקים':'seed-game'};
const _STALE_URL=/github\.io|^(byond|clinicmate|bach|kadur|games)\/$/i;
let _migrated=false;
S.projects.forEach(p=>{
  if(_OLD_NAMES[p.name]&&p.id!==_OLD_NAMES[p.name]&&!S.projects.some(q=>q!==p&&q.id===_OLD_NAMES[p.name])){p.id=_OLD_NAMES[p.name];_migrated=true;}
  const r=REG[p.id];
  if(r){
    if(p.name!==r.name){p.name=r.name;_migrated=true;}
    if(p.descV!==5){p.description=r.desc;p.descV=5;_migrated=true;}
    if((!p.url||_STALE_URL.test(p.url))&&p.url!==r.url){p.url=r.url;_migrated=true;}
  }
});
if(S.view==='apps'||!S.view)S.view='home';
// Add newly-registered apps that existing (non-empty) installs don't have yet
if(S.projects.length>0&&!S.projects.find(p=>p.id==='seed-dror')){
  const now=Date.now();
  S.projects.push({
    id:'seed-dror',name:'אצל דרור',emoji:'🍽️',url:'https://claude.ai/artifact/VeYn1FfsdYR9ssQZbc9j2D',
    description:'אתר המותג של שף דרור: בשר, רטבים וסלטים, בישול ארוך, תבשילים ודברים מיוחדים.',
    status:'active',category:'מזון',
    tasks:[
      {id:uid(),text:'חיבור תמונות אמיתיות של המנות',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'חיבור טופס יצירת הקשר לשירות שליחה אמיתי',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'הוספת מוצרים ראשונים לכל קטגוריה',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'קמפיין השקה ברשתות החברתיות',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'סטטוס',body:'האתר פורסם כ-Artifact ב-claude.ai (לא דומיין עצמאי עדיין). תמונות הן איורי SVG כי Artifact לא טוען תמונות חיצוניות.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  });
  _migrated=true;
}
if(_migrated)save();

if(S.projects.length===0){
  const now=Date.now();
  S.projects=[{
    id:'seed-bi',name:'ביונד אינטימה',emoji:'💜',url:'https://byondintima-d1d4e.web.app/',
    description:'מארזי ערבים לזוגות עם מלווה דיגיטלי, משחקים ויועץ AI. החנות והאזור האישי של הזוג.',
    status:'active',category:'משחק',
    tasks:[
      {id:uid(),text:'עיצוב לוח המשחק וכרטיסיות',done:true,priority:'high',createdAt:now},
      {id:uid(),text:'פיתוח גרסת אפליקציה מובייל',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'קמפיין שיווק ברשתות חברתיות',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'הגשה לחנויות אפליקציות',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'קונספט',body:'משחק שמביא זוגות וחברים קרובים יותר דרך שאלות ואתגרים מותאמים. כבר יש גרסת לוח — השלב הבא הוא אפליקציה.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  },{
    id:'seed-cm',name:'ClinicMate',emoji:'🏥',url:'https://clinicmate.co.il/',
    description:'מערכת ניהול חכמה לקליניקות ומטפלים — תיאום תורים, תיקי מטופלים ומעקב טיפולים.',
    status:'active',category:'SaaS',
    tasks:[
      {id:uid(),text:'מפרט דרישות ופונקציות מערכת',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'עיצוב UI/UX לממשק הקליניקה',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'פיתוח מודול תיאום תורים',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'אינטגרציה עם מערכות תשלום',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'רעיון מרכזי',body:'מערכת CRM ייעודית למטפלים — טיפול בתיקי מטופלים, תזכורות אוטומטיות, וניהול תשלומים במקום אחד.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  },{
    id:'seed-pb',name:'פרחי באך',emoji:'🌸',url:'https://bach-flowers-site.vercel.app/',
    description:'38 פרחי באך ופרח החירום: אבחון עצמי, תערובת אישית ויומן מעקב יומי.',
    status:'active',category:'בריאות',
    tasks:[
      {id:uid(),text:'תיעוד כל 38 פרחי באך עם תיאורים',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'בניית שאלון אבחון עצמי',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'עיצוב אפליקציה — פלטה צבעים רכה',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'שיווק לקהל מטפלים הוליסטיים',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'קהל יעד',body:'מטפלים הוליסטיים, אנשים המחפשים רפואה משלימה, ומתעניינים בבריאות רגשית טבעית.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  },{
    id:'seed-kb',name:'כדור בדולח',emoji:'🔮',url:'https://kadur-habdolach.vercel.app/',
    description:'כדור בדולח אינטראקטיבי: שאלות לכדור, קלף היום, מזלות ונומרולוגיה.',
    status:'active',category:'בידור',
    tasks:[
      {id:uid(),text:'הגדרת קונספט ואופי האפליקציה',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'עיצוב ממשק מיסטי וייחודי',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'שילוב AI לתחזיות מותאמות אישית',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'בניית מנוע אסטרולוגיה',done:false,priority:'med',createdAt:now}
    ],
    notes:[{id:uid(),title:'ויב',body:'עיצוב כהה, כוכבים, אנימציות מיסטיות. חוויה שמרגישה אמיתית ומיוחדת — לא עוד אפליקציית הורוסקופ רגילה.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  },{
    id:'seed-game',name:'ערב משחקים',emoji:'🎮',url:'https://erev-mischakim-jfkpt.web.app/',
    description:'פלטפורמת משחקים מגוונת — ​מינגלים, טריוויה, אתגרים חברתיים ועוד.',
    status:'active',category:'משחקים',
    tasks:[
      {id:uid(),text:'רשימת משחקים שייכנסו לאפליקציה',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'עיצוב מערכת ניקוד ומשחק מרובה משתתפים',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'פיתוח משחק ראשון כ-MVP',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'אסטרטגיית מונטיזציה',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'גישה',body:'אוסף משחקים חברתיים שאפשר לשחק עם חברים. מתאים למסיבות, ערבי חברים, זוגות. ביונד אינטימה יכול להיות אחד המשחקים פנימה.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  },{
    id:'seed-dror',name:'אצל דרור',emoji:'🍽️',url:'https://claude.ai/artifact/VeYn1FfsdYR9ssQZbc9j2D',
    description:'אתר המותג של שף דרור: בשר, רטבים וסלטים, בישול ארוך, תבשילים ודברים מיוחדים.',
    status:'active',category:'מזון',
    tasks:[
      {id:uid(),text:'חיבור תמונות אמיתיות של המנות',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'חיבור טופס יצירת הקשר לשירות שליחה אמיתי',done:false,priority:'high',createdAt:now},
      {id:uid(),text:'הוספת מוצרים ראשונים לכל קטגוריה',done:false,priority:'med',createdAt:now},
      {id:uid(),text:'קמפיין השקה ברשתות החברתיות',done:false,priority:'low',createdAt:now}
    ],
    notes:[{id:uid(),title:'סטטוס',body:'האתר פורסם כ-Artifact ב-claude.ai (לא דומיין עצמאי עדיין). תמונות הן איורי SVG כי Artifact לא טוען תמונות חיצוניות.',createdAt:now}],
    contacts:[],campaigns:[],createdAt:now
  }];
  save();
}

S.view='home';
if('serviceWorker'in navigator&&window.isSecureContext)addEventListener('load',()=>{navigator.serviceWorker.register('sw.js').catch(()=>{});});
try{const th=localStorage.getItem('crm_theme');if(th==='dark'||th==='light')document.documentElement.dataset.theme=th;}catch(e){}
syncThemeColor();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',syncThemeColor);
document.querySelectorAll('.overlay').forEach(o=>{o.setAttribute('role','dialog');o.setAttribute('aria-modal','true');const t=o.querySelector('.modal-title');if(t){if(!t.id)t.id=o.id+'-t';o.setAttribute('aria-labelledby',t.id);}});
document.querySelectorAll('.modal-close').forEach(b=>b.setAttribute('aria-label','סגור'));
document.querySelectorAll('.btn-icon[title]').forEach(b=>{if(!b.getAttribute('aria-label'))b.setAttribute('aria-label',b.title);});
document.querySelectorAll('.form-group').forEach(g=>{const l=g.querySelector('label.form-label:not([for])'),c=g.querySelector('input,select,textarea');if(l&&c&&c.id)l.setAttribute('for',c.id);});
const _gs=document.getElementById('gsearch');if(_gs)_gs.setAttribute('aria-label','חיפוש');
window.addEventListener('storage',e=>{
  if(e.key!==SK||!e.newValue)return;
  const keep={view:S.view,pid:S.pid,tab:S.tab};
  load();Object.assign(S,keep);render();
});
window.addEventListener('message',e=>{
  const f=document.getElementById('browser-frame');
  if(f&&e.source===f.contentWindow&&e.data&&e.data.type==='crm:close')closeBrowser();
});
syncNav();syncTopbar();
const _startHash=location.hash.slice(1);
if(_startHash&&S.projects.find(x=>x.id===_startHash)){openProject(_startHash);}
else{render();}
tickScheduled();setInterval(tickScheduled,30000);
