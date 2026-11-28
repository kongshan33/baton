/* Baton 原型 v2 · 通知面板（R14、R23.7～23.8）
 * 所有页面共用：点顶栏铃铛向下展开。只放“需要你处理”和“刚发生的结果”，渠道细节在设置 › 通知。
 * 在捕获阶段接管 #bell 的点击，页面里原来的占位提示不再触发。数据为示意。
 */
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const css = `
.np{position:fixed;z-index:60;width:min(380px,calc(100vw - 24px));background:#fff;border:1px solid #E5E5E5;border-radius:16px;box-shadow:0 18px 48px rgba(0,0,0,.14);overflow:hidden;transform-origin:top right;opacity:0;transform:translateY(-6px) scale(.98);transition:opacity .18s,transform .3s cubic-bezier(.34,1.56,.64,1);font:13px/1.5 Inter,"PingFang SC","Noto Sans SC",system-ui,sans-serif;color:#1A1A1A}
.np.show{opacity:1;transform:none}
.np-h{display:flex;align-items:center;gap:8px;padding:12px 14px 10px}
.np-h b{flex:1;font-size:14px}
.np-h button{font:inherit;font-size:12px;color:#5C5C5C;background:none;border:0;padding:4px 6px;border-radius:8px;cursor:pointer}
.np-h button:hover{background:#EDEDED;color:#1A1A1A}
.np-h button:disabled{opacity:.4;cursor:default;background:none}
.np-l{list-style:none;margin:0;padding:0 6px 6px;max-height:min(420px,60vh);overflow:auto}
.np-g{padding:8px 8px 4px;font-size:11px;color:#9E9E9E}
.np-i{animation:npIn .3s cubic-bezier(.34,1.56,.64,1) both}
.np-i button{display:grid;grid-template-columns:8px minmax(0,1fr) auto;gap:10px;align-items:start;width:100%;padding:9px 8px;border:0;border-radius:10px;background:none;text-align:left;font:inherit;color:inherit;cursor:pointer;transition:background .15s}
.np-i button:hover,.np-i button:focus-visible{background:#F5F5F5;outline:none}
.np-i .dot{width:7px;height:7px;margin-top:6px;border-radius:50%;background:transparent}
.np-i.unread .dot{background:#1A1A1A}
.np-i.need.unread .dot{background:#B45309}
.np-i.fail.unread .dot{background:#C0362C}
.np-i .t{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.np-i:not(.unread) .t{font-weight:400;color:#5C5C5C}
.np-i .s{display:block;margin-top:1px;font-size:12px;color:#5C5C5C}
.np-i .m{display:flex;gap:6px;margin-top:4px;font-size:11px;color:#9E9E9E}
.np-i .pj{padding:0 6px;border-radius:99px;background:#EDEDED;color:#5C5C5C}
.np-i .k{font-size:11px;font-weight:600;white-space:nowrap;color:#5C5C5C}
.np-i.need .k{color:#7A3A06}
.np-i.fail .k{color:#8E2219}
.np-e{padding:22px 14px 26px;text-align:center;color:#5C5C5C}
.np-e i{display:block;margin:0 auto 6px;font-style:normal;font-size:18px}
.np-f{display:flex;align-items:center;gap:10px;padding:10px 14px;border-top:1px solid #E5E5E5;font-size:12px;color:#5C5C5C}
.np-f .sp{flex:1}
.np-f a{color:#1A1A1A;text-decoration:none;font-weight:600}
.np-f a:hover{text-decoration:underline}
.np-sw{position:relative;width:32px;height:18px;border-radius:99px;background:#D4D4D4;border:0;cursor:pointer;transition:background .2s;flex:none}
.np-sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .2s}
.np-sw[aria-checked="true"]{background:#1A1A1A}
.np-sw[aria-checked="true"]::after{transform:translateX(14px)}
.np-ch{padding:0 14px 10px;font-size:11px;color:#9E9E9E}
@keyframes npIn{from{opacity:0;transform:translateY(-4px)}}
@media (prefers-reduced-motion:reduce){.np,.np-i{transition:none!important;animation:none!important}}
`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.append(st);

  const here = (location.pathname.split('/').pop() || '').replace('.html', '');
  const N = [
    { id: 1, kind: 'need', k: '需要你', t: '修复登录超时后不跳转', s: '契约草稿还差 1 个问题：超时后跳回哪个页面？', pj: 'baton', at: '2 分钟前', href: '02-draft.html', unread: true },
    { id: 2, kind: 'need', k: '需要你', t: '搜索结果按相关度排序', s: '多改了 src/search/legacy.ts，要不要扩大范围？', pj: 'baton', at: '8 分钟前', href: '03-running.html?need=scope', unread: true },
    { id: 3, kind: 'fail', k: '卡住了', t: '首页加载提速', s: 'Codex 额度用完，已停写，等你决定改派还是等 19:14 恢复', pj: 'shop-web', at: '15 分钟前', href: '01-today.html', unread: true, other: true },
    { id: 4, kind: 'done', k: '完成', t: '导出 CSV 支持自定义列', s: '检查 12/12 · 独立审查通过 · 可以加入合并队列', pj: 'baton', at: '21 分钟前', href: '04-report.html?clean=1', unread: false },
    { id: 5, kind: 'done', k: '已合并', t: '清理旧的日志格式', s: '已推送到 origin/main · Telegram 送达：未知', pj: 'baton', at: '1 小时前', href: '05-merge-queue.html', unread: false },
  ];
  let dnd = true, panel = null;
  const bell = () => document.getElementById('bell');
  const toast = (msg) => {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove('show'), 2600);
  };
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function itemHTML(n, i) {
    return `<li class="np-i ${n.kind}${n.unread ? ' unread' : ''}" style="animation-delay:${reduce ? 0 : i * 40}ms"><button type="button" data-id="${n.id}">`
      + '<span class="dot" aria-hidden="true"></span>'
      + `<span><span class="t">${esc(n.t)}</span><span class="s">${esc(n.s)}</span><span class="m"><span class="pj">${esc(n.pj)}</span><span>${esc(n.at)}</span></span></span>`
      + `<span class="k">${esc(n.k)}</span></button></li>`;
  }
  function render() {
    const need = N.filter((n) => n.kind !== 'done'), rest = N.filter((n) => n.kind === 'done');
    const unread = N.filter((n) => n.unread).length;
    panel.innerHTML = `<div class="np-h"><b id="npTitle">通知</b><button type="button" data-a="read"${unread ? '' : ' disabled'}>全部已读</button></div>`
      + (N.length ? '<ul class="np-l">'
        + (need.length ? '<li class="np-g">需要你</li>' + need.map(itemHTML).join('') : '')
        + (rest.length ? '<li class="np-g">最近结果</li>' + rest.map((n, i) => itemHTML(n, i + need.length)).join('') : '')
        + '</ul>' : '<div class="np-e"><i aria-hidden="true">✓</i>没有新通知。进行中的任务不会打扰你。</div>')
      + '<div class="np-ch">只在开始、卡住、需要你和完成时通知 · 应用内 · 桌面 · Telegram 未连接</div>'
      + `<div class="np-f"><span>勿扰 22:00–08:00</span><button class="np-sw" type="button" role="switch" aria-checked="${dnd}" aria-label="勿扰" data-a="dnd"></button><span class="sp"></span><a href="07-settings.html#notify">通知设置</a></div>`;
  }
  function place() {
    const b = bell().getBoundingClientRect();
    panel.style.top = (b.bottom + 8) + 'px';
    panel.style.right = Math.max(12, innerWidth - b.right) + 'px';
  }
  function open() {
    if (panel) { close(); return; }
    panel = document.createElement('div');
    panel.className = 'np';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'npTitle');
    render();
    document.body.append(panel);
    place();
    requestAnimationFrame(() => panel && panel.classList.add('show'));
    bell().setAttribute('aria-expanded', 'true');
    const first = panel.querySelector('.np-i button');
    if (first) first.focus({ preventScroll: true });
    panel.addEventListener('click', onPanel);
  }
  function close(focusBell) {
    if (!panel) return;
    const p = panel;
    panel = null;
    p.classList.remove('show');
    setTimeout(() => p.remove(), reduce ? 0 : 200);
    const b = bell();
    if (b) { b.setAttribute('aria-expanded', 'false'); if (focusBell) b.focus(); }
  }
  function syncBadge() {
    const badge = document.getElementById('badge') || document.querySelector('#bell .badge');
    const n = N.filter((x) => x.unread && x.kind !== 'done').length;
    if (badge) { badge.hidden = n === 0; badge.textContent = n; }
    const b = bell();
    if (b) b.setAttribute('aria-label', n ? `通知，${n} 件事需要你` : '通知');
  }
  function onPanel(e) {
    const a = e.target.closest('[data-a]');
    if (a && a.dataset.a === 'read') { N.forEach((n) => { n.unread = false; }); render(); syncBadge(); return; }
    if (a && a.dataset.a === 'dnd') { dnd = !dnd; render(); toast(dnd ? '已开启勿扰：夜里合并成一条摘要，不丢消息' : '已关闭勿扰'); return; }
    const it = e.target.closest('.np-i button');
    if (!it) return;
    const n = N.find((x) => x.id === Number(it.dataset.id));
    n.unread = false;
    syncBadge();
    if (n.other) { close(); toast(`已切换到项目 ${n.pj}（示意）`); setTimeout(() => { location.href = n.href; }, reduce ? 0 : 700); return; }
    if (n.href.split('?')[0] === here + '.html') { close(); toast('就是这一页'); return; }
    location.href = n.href;
  }
  addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('#bell');
    if (b) { e.stopImmediatePropagation(); e.preventDefault(); open(); return; }
    if (panel && !panel.contains(e.target)) close();
  }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel) close(true); });
  addEventListener('resize', () => { if (panel) place(); });
  const init = () => { const b = bell(); if (b) { b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false'); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
