/* Baton 原型 v2 · 连接与写入状态（R13.5、R13.9、R13.10）
 * 所有页面共用。正常时不显示任何东西；只在断线、补齐、重新同步时在顶栏下方出现一条细横幅。
 * 演示：在地址里加 ?conn=drop（断线后按游标补齐）或 ?conn=resync（游标过期，重新加载快照）。
 * 写入超时：window.BatonWrite(button, run) 在 30 秒（演示缩短为 3 秒）没有结果时把按钮置为失败并说明原因。
 */
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const css = `
.cx{position:sticky;top:56px;z-index:4;display:flex;align-items:center;justify-content:center;gap:8px;height:0;overflow:hidden;background:#1A1A1A;color:#fff;font:12px/1 Inter,"PingFang SC",system-ui,sans-serif;transition:height .3s cubic-bezier(.34,1.56,.64,1)}
.cx.show{height:32px}
.cx.warn{background:#FBEBD3;color:#7A3A06}
.cx .d{width:6px;height:6px;border-radius:50%;background:currentColor;animation:cxp 1s ease-in-out infinite}
.cx.ok .d{animation:none}
.cx button{margin-left:6px;padding:3px 10px;border:0;border-radius:99px;background:rgba(255,255,255,.16);color:inherit;font:inherit;font-weight:600;cursor:pointer}
.cx.warn button{background:#fff}
body.cx-stale main{opacity:.45;pointer-events:none;transition:opacity .3s}
.tk-fail{background:#FADDD9!important;color:#8E2219!important;box-shadow:none!important}
@keyframes cxp{50%{opacity:.3}}
.cx-spin{display:inline-block;width:12px;height:12px;margin-right:6px;vertical-align:-2px;border:2px solid rgba(127,127,127,.35);border-top-color:currentColor;border-radius:50%;animation:cxr .8s linear infinite}
@keyframes cxr{to{transform:rotate(360deg)}}
`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.append(st);
  const bar = document.createElement('div');
  bar.className = 'cx';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  const top = document.querySelector('header.top');
  if (top) top.after(bar); else document.body.prepend(bar);
  const show = (cls, html) => { bar.className = 'cx show ' + cls; bar.innerHTML = html; };
  const hide = (ms) => setTimeout(() => { bar.className = 'cx'; }, reduce ? 0 : ms);
  const T = (ms) => (reduce ? 0 : ms);

  function drop(mode) {
    show('', '<span class="d" aria-hidden="true"></span>和本机服务的连接断了，正在重连…');
    setTimeout(() => {
      if (mode === 'resync') {
        document.body.classList.add('cx-stale');
        show('', '<span class="d" aria-hidden="true"></span>断开太久，正在重新加载当前状态…');
        setTimeout(() => {
          document.body.classList.remove('cx-stale');
          show('warn ok', '<span class="d" aria-hidden="true"></span>已重新同步。断开期间的部分事件明细补不回来，当前状态是准确的<button type="button">知道了</button>');
          bar.querySelector('button').addEventListener('click', () => hide(0));
        }, T(1600));
      } else {
        show('ok', '<span class="d" aria-hidden="true"></span>已重连，补上了断开期间的 7 条事件');
        hide(2600);
      }
    }, T(2200));
  }
  window.BatonConnDrop = drop;

  window.BatonWrite = (btn, run, opt) => {
    const o = Object.assign({ timeout: 3000, fail: false, label: btn.textContent }, opt || {});
    btn.disabled = true;
    btn.innerHTML = '<span class="cx-spin" aria-hidden="true"></span>处理中';
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      btn.disabled = false;
      btn.classList.add('tk-fail');
      btn.textContent = '没有响应，重试';
      const why = document.createElement('span');
      why.className = 'fine tk-why';
      why.style.cssText = 'margin-left:8px;color:#8E2219;font-size:11px';
      why.textContent = '30 秒内没有收到服务的结果；按服务返回的事实显示，没有当作成功';
      if (!btn.nextElementSibling || !btn.nextElementSibling.classList.contains('tk-why')) btn.after(why);
      btn.addEventListener('click', function again() {
        btn.removeEventListener('click', again);
        btn.classList.remove('tk-fail');
        if (why.parentNode) why.remove();
        window.BatonWrite(btn, run, Object.assign({}, o, { fail: false }));
      }, { once: true });
    }, T(o.timeout));
    if (!o.fail) setTimeout(() => { if (done) return; done = true; clearTimeout(t); btn.disabled = false; btn.textContent = o.label; run(); }, T(700));
  };

  const q = new URLSearchParams(location.search).get('conn');
  if (q === 'drop' || q === 'resync') setTimeout(() => drop(q), T(1500));
})();
