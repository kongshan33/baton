/* Baton 原型 v2 · 项目切换器（R23）。各页面共用；数据为示意。 */
(() => {
  'use strict';
  const host = document.querySelector('.project');
  if (!host) return;
  const PROJECTS = [
    { id: 'baton', name: 'baton', path: '~/Documents/Baton', run: 4, need: 1 },
    { id: 'shop-web', name: 'shop-web', path: '~/Code/shop-web', run: 1, need: 1 },
    { id: 'docs-site', name: 'docs-site', path: '~/Code/docs-site', run: 0, need: 0 },
  ];
  const KEY = 'baton-proto-project';
  let cur = PROJECTS.find((p) => p.id === localStorage.getItem(KEY)) || PROJECTS[0];
  const css = document.createElement('style');
  css.textContent = [
    '.psw{position:relative}',
    '.psw>button{display:flex;align-items:center;gap:6px;padding:4px 8px 4px 10px;border-radius:99px;color:var(--ink-2);font-size:12px}',
    '.psw>button:hover,.psw>button[aria-expanded="true"]{background:var(--fill);color:var(--ink)}',
    '.psw>button svg{transition:transform .2s}',
    '.psw>button[aria-expanded="true"] svg{transform:rotate(180deg)}',
    '.psw .dot{width:6px;height:6px;border-radius:50%;background:var(--warn)}',
    '.pmenu{position:absolute;left:0;top:calc(100% + 8px);z-index:30;width:280px;padding:6px;border-radius:14px;background:var(--surface);border:1px solid var(--line);box-shadow:0 16px 40px rgba(0,0,0,.14);animation:pmIn .25s cubic-bezier(.34,1.56,.64,1)}',
    '.pmenu[hidden]{display:none}',
    '.pi{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border-radius:10px;text-align:left;font-weight:400}',
    '.pi:hover,.pi:focus-visible{background:var(--fill)}',
    '.pi .av{flex:none;width:26px;height:26px;border-radius:8px;display:grid;place-items:center;background:var(--ink);color:#fff;font-size:12px;font-weight:700}',
    '.pi .nm{flex:1;min-width:0}',
    '.pi .nm b{display:block;font-weight:600;color:var(--ink)}',
    '.pi .nm small{display:block;font:11px ui-monospace,Menlo,monospace;color:var(--neutral);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pi .ct{display:flex;gap:4px;font-size:10.5px;font-weight:600}',
    '.pi .ct span{padding:1px 7px;border-radius:99px;background:var(--info-bg);color:#1A1A1A}',
    '.pi .ct span.n{background:var(--warn-bg);color:var(--warn-ink)}',
    '.pi.on .av{background:var(--ok)}',
    '.pi.add{color:var(--info);font-weight:600;border-top:1px solid var(--line);border-radius:0 0 10px 10px;margin-top:4px;padding-top:10px}',
    '@keyframes pmIn{from{opacity:0;transform:translateY(-6px) scale(.97)}}',
  ].join('\n');
  document.head.append(css);
  const wrap = document.createElement('span');
  wrap.className = 'psw';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div');
  menu.className = 'pmenu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  wrap.append(btn, menu);
  host.replaceWith(wrap);
  const others = () => PROJECTS.filter((p) => p !== cur).reduce((n, p) => n + p.need, 0);
  function paintBtn() {
    btn.innerHTML = `<span></span>${others() ? '<i class="dot" aria-hidden="true"></i>' : ''}`
      + '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    btn.firstChild.textContent = cur.name;
    btn.title = cur.path;
    btn.setAttribute('aria-label', `当前项目 ${cur.name}，位于 ${cur.path}${others() ? `；其他项目有 ${others()} 件事需要你` : ''}，切换项目`);
  }
  function paintMenu() {
    menu.innerHTML = PROJECTS.map((p) => `<button class="pi${p === cur ? ' on' : ''}" type="button" role="menuitem" data-p="${p.id}">`
      + `<span class="av">${p.name[0].toUpperCase()}</span><span class="nm"><b>${p.name}</b><small>${p.path}</small></span>`
      + `<span class="ct">${p.run ? `<span>进行中 ${p.run}</span>` : ''}${p.need ? `<span class="n">需要你 ${p.need}</span>` : ''}</span></button>`).join('')
      + '<a class="pi add" role="menuitem" href="00-onboarding.html?add=1">＋ 添加项目</a>';
  }
  function open(v) {
    menu.hidden = !v;
    btn.setAttribute('aria-expanded', String(v));
    if (v) { paintMenu(); const f = menu.querySelector('.pi.on'); if (f) f.focus(); }
  }
  function note(text) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2800);
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); open(menu.hidden); });
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (!b) return;
    const p = PROJECTS.find((x) => x.id === b.dataset.p);
    open(false);
    if (p === cur) return;
    cur = p;
    localStorage.setItem(KEY, p.id);
    paintBtn();
    note(`已切换到 ${p.name}。其他项目的任务照常在后台运行（原型只有 baton 的示意数据）`);
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { open(false); btn.focus(); } });
  paintBtn();
})();
