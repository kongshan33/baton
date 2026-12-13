const dialog = $('#dialog');
let tipTimeout;
function flash(t) {
  clearTimeout(tipTimeout);
  $('#feedback').textContent = t;
  tipTimeout = setTimeout(() => ($('#feedback').textContent = ''), 3200);
}
function pop(title, body = '', foot = btn('知道了', 'dismiss')) {
  dialog.innerHTML = `<div class="line"><h2>${title}</h2>${ib('close', '关闭', 'dismiss')}</div>${body}${foot ? bar(foot) : ''}`;
  dialog.setAttribute('aria-label', title);
  if (!dialog.open) dialog.showModal();
}
function jump(n) {
  if (dialog.open) dialog.close();
  if (n === current) render();
  else location.hash = number(n);
}
function render() {
  const frame = frames.find((f) => f.id === Number(location.hash.slice(1))) || frames[0];
  current = frame.id;
  if (current === 19 || current === 20) {
    state.running = state.stopping = state.draft = false;
  }
  if ([30, 31, 33].includes(current)) state.inspecting = false;
  if (current === 15 && state.running) state.stopping = true;
  const narrow = param.has('narrow');
  document.body.classList.toggle('narrow', narrow);
  document.body.classList.toggle('export', param.has('export'));
  document.title = `${number(current)} · ${frame.title} | Baton v3`;
  const rail = $('#rail');
  rail.innerHTML = `<a href="index.html#frame${number(current)}">← 图册</a><span class="optional">模拟　/　36 屏</span>
 <select aria-label="选择原型画面" id="jump">${frames.map((f) => `<option value="${f.id}" ${f === frame ? 'selected' : ''}>${number(f.id)}　${f.title}</option>`).join('')}</select>
 <div class="grow"></div><button data-act="notes">说明</button><a class="optional" href="${shot(current, narrow ? 'mobile' : 'desktop')}">原图 ↗</a>
 <a href="${narrow ? '?' : '?narrow=1'}#${number(current)}">${narrow ? '桌面' : '窄屏'}</a>
 <button class="next" data-to="${frame.next}">演示下一步 →</button>`;
  $('#jump').onchange = (e) => jump(Number(e.target.value));
  $('#stage').innerHTML = view(current);
  if (current === 9) {
    for (const name of ['verify', 'developer']) if (state[name]) $('#' + name).value = state[name];
  }
  if (current === 5)
    $('#input').closest('.composer').querySelector('[data-act=submit]').disabled = true;
  const heading = $('#stage h1') || $('#stage article') || $('#stage button');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}
const field = (name) => document.querySelector(`[name="${name}"]:checked`)?.value;
function routeAction(act) {
  const input = $('#input') || $('#first');
  const value = input?.value.trim();
  const confirm = (message, body, text, action) =>
    pop(message, `<p>${body}</p>`, actions(textBtn('取消', 'dismiss'), main(text, action)));
  switch (act) {
    case 'dismiss':
      dialog.close();
      break;
    case 'notes': {
      const f = frames[current - 1];
      pop(
        `${number(current)}　${f.title}`,
        `<p>${f.note}</p><p>任务 42.${f.phase} · R${35 + f.phase}　|　仅演示，无外部操作</p><p>点击页面中的控件体验操作。需要等待后台结果时，可用“演示下一步”切到下一张固定样例。选择场景可查看其他分支。</p>`,
        btn('重置本次演示', 'reset'),
      );
      break;
    }
    case 'reset':
      location.reload();
      break;
    case 'nav':
      pop('导航', `<div class="side">${nav()}</div>`, '');
      break;
    case 'project':
      pop(
        '选择项目',
        box(
          row('box', 'Libitu', '当前示例项目', link('使用', 'dismiss')),
          row('plus', '添加项目', '', link('选择仓库', 34)),
        ),
        '',
      );
      break;
    case 'history':
      pop(
        '全部任务',
        box(
          row(
            'file',
            '修复录音播放异常',
            state.archived ? '已暂存' : '候选 38ba56c',
            link('查看', state.merged ? 27 : state.submitted ? 22 : 19),
          ),
          row('lock', '只读检查 IN-024', '', link('查看', 30)),
          row('file', '草稿 B7D2', '', link('继续', 7)),
        ),
        '',
      );
      break;
    case 'agents':
      pop(
        'Agent 舰队',
        box(
          row('ok', 'Codex · 开发', '已认证 · 本次开发者'),
          row('warn', 'Claude Code · 审查', '认证过期或额度不足', link('处理', 13)),
        ),
      );
      break;
    case 'settings':
      pop(
        '项目设置',
        box(
          row('box', '项目与必需检查', 'Libitu', link('设置', 35)),
          row('agent', '独立审查', '复验与可用性', link('资格', 13)),
          row('settings', '桌面快捷键', '', link('管理', 'hotkey')),
        ),
      );
      break;
    case 'hotkey':
      pop(
        '快速委托快捷键',
        '<label>唤起方式<select><option>⌥ B</option><option>⌃ ⇧ B</option><option>关闭，仅使用菜单栏</option></select></label><p>组合键被占用时，请换一组。始终可从菜单打开。</p>',
        main('保存示例', 'dismiss'),
      );
      break;
    case 'stopService':
      pop(
        '仍有任务正在执行',
        '<p>当前有 3 个任务。停止服务前需处理活动执行并确认停写。</p>',
        main('查看任务', 11),
      );
      break;
    case 'closeQuick':
      if (value) confirm('放弃这段输入吗？', '未提交的内容会从本次演示清除。', '放弃', 'discard');
      else jump(2);
      break;
    case 'discard':
      state.goal = '';
      jump(2);
      break;
    case 'query':
      pop(
        'Libitu · B7D2',
        note('已形成草稿', '尚未启动。只有在指挥台确认后才会开始。'),
        main('查看草稿', 7),
      );
      break;
    case 'manual':
      state.goal = value || sample;
      state.origin = '手工填写';
      jump(9);
      break;
    case 'attach':
      pop(
        '添加上下文',
        note('仅加入选择的示例资料', 'playback-notes.md　·　2 KB　·　不会访问本机文件。'),
        main('附加示例', 'attached'),
      );
      break;
    case 'attached':
      state.attachment = true;
      dialog.close();
      $('#clip').innerHTML = btn('playback-notes.md ×', 'detach', 'key');
      break;
    case 'detach':
      state.attachment = false;
      $('#clip').innerHTML = '';
      break;
    case 'import':
      pop(
        '导入讨论',
        '<label>粘贴讨论摘要<textarea id="paste" rows="4"></textarea></label>',
        actions(btn('查看 MCP 示例', 1), main('整理为草稿', 'pasted')),
      );
      break;
    case 'pasted':
      state.goal = $('#paste').value.trim() || sample;
      state.origin = '粘贴的讨论';
      jump(7);
      break;
    case 'mic':
      pop(
        '本机听写',
        '<p>原型不会访问麦克风。使用示例填入文字后仍需手动提交。</p>',
        main('填入示例', 'dictate'),
      );
      break;
    case 'dictate':
      dialog.close();
      input.value = sample;
      input.focus();
      break;
    case 'submit':
    case 'first':
      if (!value && state.intent === '完成') {
        flash('请先写下任务目标');
        input.focus();
        break;
      }
      state.goal = value || sample;
      state.origin = current === 3 ? '桌面快速输入' : current === 11 ? '今天' : '新项目';
      jump(act === 'first' ? 35 : state.intent === '完成' ? 7 : 28);
      break;
    case 'keep':
      flash('输入已保留在本窗口');
      break;
    case 'reconnect':
      state.goal = value;
      jump(3);
      flash('已重连，请核对后提交');
      break;
    case 'answer':
      state.reply = field('answer');
      state.changes = state.reply;
      jump(7);
      break;
    case 'save':
      if (!$('#edit').reportValidity()) break;
      for (const id of ['goal', 'paths', 'criteria', 'unchanged', 'verify', 'developer'])
        state[id] = $('#' + id).value.trim();
      state.changes = '已保存目标、范围、验收与偏好，请核对当前版本。';
      jump(7);
      break;
    case 'files':
      pop('本次允许的文件', state.paths ? `<pre>${escapeHTML(state.paths)}</pre>` : diffFiles());
      break;
    case 'preflight':
      jump(7);
      flash('示例复验通过，尚未启动');
      break;
    case 'hold':
      state.draft = true;
      jump(11);
      flash('已保存草稿，尚未启动');
      break;
    case 'start':
      state.draft = false;
      state.running = true;
      state.stopping = state.archived = state.submitted = state.merged = false;
      state.external = current === 32;
      state.returned = false;
      jump(12);
      break;
    case 'related':
      pop('后台自动处理', note('无需操作', '位置空出后自动继续。不会跳过冲突检查。'));
      break;
    case 'later':
      state.later = !state.later;
      if (current === 8) state.draft = true;
      jump(11);
      flash('只调整顺序，不视为已处理');
      break;
    case 'certify':
      if (field('resume')) {
        state.resolved = true;
        jump(11);
        flash('示例复验通过，继续原派工');
      } else
        pop(
          '复验已通过',
          note('原候选仍在等待', '未勾选自动继续，可以手动重试。'),
          main('重试派工', 'resume'),
        );
      break;
    case 'quota':
      pop(
        '额度已恢复',
        note('仍需核对角色资格', '当前示例还需复验只读审查能力。'),
        main('查看资格', 13),
      );
      break;
    case 'resume':
      state.resolved = true;
      jump(11);
      break;
    case 'approve':
      state.running = true;
      jump(12);
      flash('已授权所示版本的一次缓存构建');
      break;
    case 'deny':
      state.running = true;
      jump(12);
      flash('已拒绝联网，按原有依赖继续');
      break;
    case 'other':
      pop(
        'Baton · 修复导入提示',
        note('目标分支消失', '本项目的 main 已被移走。其他项目可以继续。', 'warn'),
        btn('返回原项目列表', 'dismiss'),
      );
      break;
    case 'cancel':
      confirm('请求取消任务？', '受理后仍须等待所有执行者停止写入。', '请求取消', 15);
      break;
    case 'code':
      pop(
        'usePlayback.ts · 第 42 行',
        '<pre>41   if (previous) {\n42     previous.pause()\n43     previous.currentTime = 0\n44   }</pre><p>切换音源前停止上一段，回到开头。</p>',
      );
      break;
    case 'archive':
      state.archived = true;
      jump(11);
      flash('已暂存，可从全部任务找回');
      break;
    case 'enqueue':
      state.submitted = true;
      state.archived = false;
      jump(22);
      break;
    case 'rework':
      if (!$('input[name="issue"]:checked') || !$('#comment').value.trim()) {
        flash('请选中一项并提供反馈');
        break;
      }
      state.returned = true;
      state.stopping = false;
      state.running = true;
      jump(12);
      break;
    case 'withdraw':
      confirm('移出本条合并？', '候选仍可在等你验收中找到，当前不会写入目标。', '移出', 'removed');
      break;
    case 'removed':
      state.submitted = false;
      state.archived = false;
      jump(19);
      break;
    case 'retryMerge':
      jump(22);
      flash('示例条件已恢复，正在重新核对');
      break;
    case 'sync':
    case 'push':
      state.merged = true;
      jump(27);
      break;
    case 'receipt':
      pop('本次交付依据', infoBlock() + diffFiles());
      break;
    case 'inspect':
      state.base = $('#base').value;
      state.selection = field('fileVersion');
      if (state.source === 'tree')
        pop(
          '核对所选版本',
          note(
            '只采集明确选择的内容',
            `player.ts · ${state.selection === 'staged' ? '暂存' : '工作树'}版本${field('extra') ? '，含所选测试' : ''}。当前示例模拟复制期间内容发生变化。`,
          ),
          main('核对当前内容', 31),
        );
      else {
        state.inspecting = state.intent !== '修好';
        state.reviewed = false;
        jump(state.intent === '修好' ? 32 : 29);
      }
      break;
    case 'cancelCheck':
      confirm('停止只读检查？', '确认执行进程停止后才清理隔离副本。', '请求停止', 15);
      break;
    case 'read':
      state.reviewed = true;
      jump(11);
      flash('已标为已阅，仍可从历史查看');
      break;
    case 'choose':
      pop(
        '选择本地仓库',
        box(
          row('folder', 'Libitu', '~/Documents/Libitu', link('选择', 'dismiss')),
          row('lock', '权限受限的目录', '演示访问失败', link('示例', 36)),
        ),
      );
      break;
    case 'setup':
      if (!field('trial') || (state.intent !== '检查' && !field('target'))) {
        flash('必要项未确认，可先保存草稿');
        break;
      }
      pop(
        '隔离试跑结束',
        box(row('ok', '类型检查', '执行通过'), row('ok', '播放回归测试', '执行通过')) +
          '<p>确认纳入两项必需检查。任务仍需单独授权。</p>',
        main('确认检查并继续', state.intent === '完成' ? 7 : 28),
      );
      break;
    default:
      throw new Error('Unknown demonstration action: ' + act);
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.to) {
    if (+b.dataset.to === 27) state.merged = true;
    jump(+b.dataset.to);
  } else if (b.dataset.act) routeAction(b.dataset.act);
  else if (b.dataset.mode) {
    state.intent = b.dataset.mode;
    b.parentElement
      .querySelectorAll('button')
      .forEach((x) => x.setAttribute('aria-pressed', String(b === x)));
    const t = $('#input') || $('#first');
    t.placeholder =
      state.intent === '完成' ? '写下你想完成的事…' : '可选，补充你希望重点关注的内容…';
  }
});
document.addEventListener('change', (e) => {
  if (e.target.name === 'source') {
    state.source = e.target.value;
    $('#sourceFiles').innerHTML = sourceFiles();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || dialog.open) return;
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'input' && current !== 5) {
    e.preventDefault();
    routeAction('submit');
  }
  if (e.key === 'Escape' && current === 3) routeAction('closeQuick');
});
document.addEventListener('submit', (e) => e.preventDefault());
window.addEventListener('hashchange', () => {
  dialog.close();
  render();
});
render();
