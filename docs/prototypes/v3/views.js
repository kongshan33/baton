function entryView(n) {
  if (n === 1)
    return `<div class="chat"><div class="chathead"><span class="chatmark">⌘</span><b>Libitu</b>${icon('right', 14)}<span>录音播放问题</span><span class="grow"></span>${badge('对话示例')}</div>
  <main><p class="muted">Codex　·　10:19</p><h1>第二种方案改动更小</h1><p>保留播放器实例。播放结束时重置进度，切换录音时移除旧监听。这样可以避免重复绑定，也不用调整评分流程。</p>
  <div class="bubble">按第二套方案做，交给 Baton。</div>
  <p class="muted">Codex　·　10:20</p><p>已把方案交给 Baton。它会核对代码和验收条件，等你确认后才会启动。</p>
  <div class="sheet"><div class="line">${brand}${badge('草稿')}</div><h2>${goal()}</h2><p>Libitu　·　3 项验收　·　预计涉及 3 个文件</p>${bar('<code>B7D2</code>', main('查看草稿 ' + icon('arrow', 16), 7))}</div>
  <div class="followup">${textBtn('查看任务进度', 'query')}</div></main></div>`;
  if (n === 2)
    return desktop(
      `<article class="popover">
  <div class="line">${brand}${badge('服务运行中', 'ok')}</div><p>3 个任务正在处理</p>
  <hr><button class="quickrow" data-to="3">${icon('plus')}<b>快速委托</b><kbd>⌥ B</kbd></button>
  ${row('home', '打开 Baton', '', link('今天', 11))}
  ${row('inbox', '需要你决定', '', link('2 项', 17))}
  ${row('ok', '等你验收', '', link('2 项', 17))}
  <hr><label class="toggle">开机自启 <input type="checkbox" checked></label>
  ${actions(textBtn('快捷键设置', 'hotkey'), textBtn('停止服务', 'stopService'), textBtn('退出', 'stopService'))}</article>`,
      'menu',
    );
  if (n === 3 || n === 5)
    return desktop(`<article class="quick"><div class="line">${brand}<div class="grow"></div>${btn(escapeHTML(state.project) + ' ' + icon('chev', 14), 'project', 'ghost')}${ib('close', '关闭', 'closeQuick')}</div>
  ${n === 5 ? note('暂时无法连接本机服务', '内容只留在这个窗口，尚未提交。', 'warn') : ''}${composer(goal(), true)}
  ${n === 5 ? actions(textBtn('保留输入', 'keep'), main('重新连接', 'reconnect')) : '<p class="hint"><kbd>esc</kbd> 关闭　 <kbd>⇧ ↵</kbd> 换行　 ·　 下一步核对内容</p>'}</article>`);
  if (n === 4)
    return shell(
      '通知',
      `${head(badge('已失效', 'time'), '这个请求已结束', '通知对应的审查资格问题已经处理。你没有对其他请求执行任何操作。')}${box(row('ok', '原请求已关闭', 'Libitu · 任务 b7304e26 · 10:18'), row('lock', '新的请求需要单独确认', '请从收件箱选择当前需要处理的事项。'))}${bar(main('返回收件箱', 17))}`,
      'compact',
    );
  return desktop(
    `<button class="notification" data-to="19"><i class="logo"></i><span><b>Libitu · 有一项结果等你验收</b><small>${goal()}</small><small>3 项验收均有证据，尚未入队。</small></span><small>现在</small></button>`,
    'notice',
  );
}
function draftView(n) {
  const fix = n === 32;
  const title = fix ? '修复重复播放并保留原改动' : goal();
  if (n === 8)
    return task(
      `${head(badge('需要你确认', 'warn'), '切换录音时，上一段怎么办？', '有一处行为会影响用户听到的内容。选定后，我会把它写入验收条件。')}
 ${box(choice('立即停止上一段　·　推荐', '与当前练习页的行为一致，避免两段录音同时发声。', 'answer', '立即停止上一段', true), choice('保留上一段的进度', '切回时允许从上次的位置继续。', 'answer', '切回时从原进度继续'), choice('由协调者决定并记录', '仅决定播放行为，不扩大操作范围。', 'answer', '协调者建议立即停止上一段'))}
 ${section('保持不变', '<p>录音采集、评分和已有音频格式。</p>')}${bar(textBtn('稍后回答', 'later'), main('确认并查看草稿', 'answer'))}`,
      'compact',
      'B7D2',
    );
  if (n === 9)
    return task(
      `${head('草稿　/　v3', '调整任务要求', '保存后回到确认卡核对。未确认前不会启动。')}
 <form id="edit"><label>目标 <small>${state.origin || '来自对话'}</small><input id="goal" value="${goal()}" required maxlength="180"></label>
 <label>允许修改的路径 <small>由 Baton 核对</small><textarea id="paths" rows="3" required>${escapeHTML(state.paths || 'src/audio/player.ts\nsrc/audio/usePlayback.ts\ntests/playback.test.ts')}</textarea></label>
 <label>验收条件 <small>每行一项</small><textarea id="criteria" rows="3" required>${escapeHTML(state.criteria || checks().join('\n'))}</textarea></label>
 <label>必须保留 <input id="unchanged" value="${escapeHTML(state.unchanged || '录音采集和评分逻辑')}"></label>
 ${fold('验证方式与开发偏好', `<label>验收方式<select id="verify"><option>已确认的项目检查与独立审查</option><option>补充人工验收</option></select></label><label>开发模型<select id="developer"><option>自动分配</option><option>Codex · 跟随默认模型</option></select></label>`, true)}</form>
 ${bar(textBtn('取消编辑', 7), main('保存并核对', 'save'))}`,
      'compact',
      'B7D2',
    );
  if (n === 10)
    return task(
      `${head(badge('仅能起草', 'warn'), '还缺一名独立审查者', '开发工具已可用。先补齐审查资格，这项工作才能按项目规则交付。')}
 ${box(row('ok', '开发 · Codex', '当前版本已认证'), row('warn', '独立审查 · Claude Code', '更新后需要复验，不能由开发者自审。', link('了解原因', 'agents')), row('ok', '项目检查', '2 项必需检查 · v12'), row('ok', '目标与提交身份', 'main　·　当前仓库已配置'))}
 ${note('复验只针对审查角色', '会使用一次认证流程的模型额度。成功后回到草稿，由你确认启动。')}
 ${bar(textBtn('保留草稿', 'hold'), main('复验审查角色', 'preflight'))}`,
      'compact',
      'B7D2',
    );
  return task(
    `${head(`${badge(fix ? '关联修复' : '待确认')} <span>${fix ? '来自检查 IN-024' : '草稿 B7D2　·　' + (state.origin || '来自 Codex')}</span>`, title, fix ? '将所选分支的原改动带入隔离工作区，再修复已复现的问题。' : '播放结束后重置进度，切换音源时清理旧监听。')}
 <p class="early">标准风险　·　目标 main → origin/main　·　要求独立审查 L2</p>
 ${state.changes ? note('刚刚调整了任务要求', escapeHTML(state.changes)) : ''}
 <div class="split"><div>
 ${fix ? note('需要重新授权整个差异', '旧检查只解释失败原因。原改动和本次修复会一起重新检查与审查。', 'warn') : ''}
 ${section(
   fix ? '带入的改动和修复范围' : '这次改什么',
   box(
     ...(fix
       ? [
           row(
             'merge',
             '原改动 · fix/replay @ c2bf021',
             '已核对作者。带入 player.ts 和 playback.test.ts 的变更。',
           ),
         ]
       : []),
     row(
       'file',
       fix
         ? '额外允许修改播放器状态管理'
         : state.paths
           ? '调整后的路径'
           : '播放器、音源切换与回归测试',
       state.paths
         ? escapeHTML(state.paths).replaceAll('\n', ' · ')
         : fix
           ? 'src/audio/usePlayback.ts'
           : '只允许修改选定的 3 个文件',
       textBtn('查看路径', 'files'),
     ),
     row('lock', '保持不变', escapeHTML(state.unchanged || '不改录音采集、评分逻辑和音频格式。')),
   ),
 )}
 ${section('怎么验收', box(...(state.criteria ? state.criteria.split('\n') : checks()).map((t, i) => row('tick', i === 1 && state.reply ? escapeHTML(state.reply) : escapeHTML(t)))))}
 ${fold(
   '完整契约和来源',
   `${kv([
     ['方案来源', fix ? '只读快照 c2bf021' : state.origin || '已导入的对话'],
     ['检查', escapeHTML(state.verify || '项目检查 v12 和独立审查')],
     ['开发模型', escapeHTML(state.developer || '自动分配')],
     ['背景', '首次播放正常，第二次点击没有声音'],
     ['默认假设', '沿用原有音频格式'],
     ['未决问题', '无'],
     ['忽略指令', '无'],
     ['已排除', '为每次播放新建播放器实例'],
   ])}${state.attachment ? '<p>附件 · playback-notes.md</p>' : ''}`,
 )}
 </div><aside class="inspector">
 ${section(
   '启动前核对',
   kv([
     ['项目', escapeHTML(state.project)],
     ['风险', '标准'],
     ['开发', '可用'],
     ['独立审查', '需 L2，当前有合格组合'],
     ['目标', 'main → origin/main'],
   ]),
 )}
 ${note('启动后可关闭页面', '需要你处理时会提醒你。合并入队仍需你确认。', 'ok')}
 </aside></div>${bar(textBtn('保存草稿', 'hold'), fix ? btn('回到原报告', 30) : btn('调整要求', 9), main(fix ? '确认并启动修复' : '确认并启动', 'start'))}`,
    'detail',
    fix ? 'D3C1' : 'B7D2',
  );
}
function inboxRows(global = false) {
  const items = [];
  const prefix = global ? 'Libitu　·　' : '';
  if (!state.draft && !state.running && !state.merged && !state.submitted && !state.archived)
    items.push(row('ok', prefix + goal(), '3 项验收有证据　·　尚未入队', link('验收', 19)));
  if (!state.reviewed && !state.inspecting)
    items.push(
      row('file', prefix + '检查分支 fix/replay', '只读报告　·　发现 1 个问题', link('查看', 30)),
    );
  return section(
    '等你验收',
    items.length ? box(...items) : '<p>暂时没有新结果。</p>',
    items.length,
  );
}
function progressRows() {
  const items = [];
  if (state.running)
    items.push(
      row(
        'wait',
        goal(),
        state.stopping ? '正在确认停写' : '正在核对本次候选',
        link('查看', state.stopping ? 15 : 12),
      ),
    );
  if (state.inspecting)
    items.push(row('wait', '检查分支 fix/replay', '固定快照 · 只读检查', link('查看', 29)));
  if (state.resolved)
    items.push(row('wait', '优化播放列表加载', '已复验，继续独立审查', link('查看', 'related')));
  if (state.submitted && !state.merged)
    items.push(row('merge', goal(), '已入队', link('合并队列', 22)));
  items.push(
    row('wait', '整理练习页缓存', '正在运行离线检查', link('检查中', 'related')),
    row('time', '统一录音按钮样式', '等待可用的开发位置', link('排队中', 'related')),
  );
  return section('正在处理', box(...items), items.length);
}
function today(n) {
  const empty = n === 18;
  const late = state.later;
  return shell(
    '今天',
    `<div class="welcome">${face(52)}<h1>${empty ? '第一件事，想交给我做什么？' : '今天想完成什么？'}</h1></div>
 ${composer()}${state.draft ? row('file', '继续草稿 B7D2', goal(), link('核对', 7)) : ''}
 ${
   empty
     ? `<div class="empty">${icon('inbox', 35)}<h2>没有需要你决定的事</h2><p>已经写好代码了？先检查改动，原文件不会被修改。</p>${btn('检查已有改动', 28)}</div>`
     : section(
         '需要你决定',
         state.resolved
           ? '<p>没有阻塞。</p>'
           : box(
               row(
                 'warn',
                 '更新后需要重新认证审查角色',
                 '优化播放列表加载　·　已保留检查结果',
                 actions(textBtn(late ? '恢复顺序' : '稍后', 'later'), btn('处理', 13)),
               ),
             ),
         state.resolved ? 0 : 1,
       ) +
       inboxRows() +
       progressRows()
 }
 `,
    'home',
  );
}
function running() {
  return task(`${head(badge('正在处理', 'wait'), state.returned ? '根据反馈修复播放行为' : state.external ? '修复重复播放并保留原改动' : goal(), '独立审查正在进行。你可以关闭页面，有结果时再回来。')}
 ${progress(['准备', '开发', '检查', '审查', '交付'], 3)}
 <div class="split"><div>${section('最近进展', box(row('wait', 'Claude Code 正在核对独立审查范围', '只读审查 · 对照 3 项验收条件', '<small>10:23</small>'), row('ok', '2 项必需检查已通过', '类型检查与播放器回归测试', '<small>10:22</small>'), row('ok', 'Codex 已提交候选', '已冻结候选 38ba56c', '<small>10:21</small>')))}
 ${fold('查看本次改动', diffFiles())}</div><aside class="inspector">${section('任务信息', infoBlock())}</aside></div>
 ${bar(textBtn('请求取消', 'cancel'), btn('回到今天', 11))}`);
}
function issueView(n) {
  if (n === 17)
    return shell(
      '收件箱',
      `${head('所有有权访问的项目', '需要你决定', '按事项统计。处理后这里和项目首页会同步更新。')}
 ${box(...(state.resolved ? [] : [row('warn', 'Libitu　·　审查认证失效', '优化播放列表加载', link('复验', 13))]), row('warn', 'Baton　·　合并目标分支已移除', '修复导入提示', link('查看', 'other')))}
 ${inboxRows(true)}
 ${fold('已失效的提醒', row('time', '原资格请求已结束', '10:18', link('查看旧提醒', 4)))}`,
      'compact',
    );
  if (n === 15)
    return task(
      `${head(badge('已受理', 'time'), '正在确认执行者已停止', '取消请求已保存。尚未确认所有写入都已停止，工作区会继续保留。')}
 ${box(row('ok', '10:24:02　收到取消请求', '未启动替补执行者'), row('wait', '10:24:03　正在等待停写确认', '原工作区仍被占用，尚未释放。'), row('dot', '确认后结束任务', '确认之前不会冻结新候选。'))}
 ${note('无需再次取消', '你可以离开。若无法确认停止，会保留现场并通知你。')}
 ${bar(btn('等待停写', 15, '', true), main('回到今天', 11))}`,
      'compact',
    );
  if (n === 16)
    return task(
      `${head(badge('需要单独批准', 'warn'), '允许为新依赖构建缓存吗？', '执行者提出引入音频解析依赖。批准只覆盖下面的版本和本次缓存构建。')}
 ${box(row('box', 'audio-parser · 2.1.0', '新增运行时依赖　·　示例包'), row('file', 'package.json 和锁文件', '锁文件摘要　ac9f11e → 3cb5b26'))}
 ${section(
   '这次授权的影响',
   kv([
     ['用途', '读取音频时长与编码信息'],
     ['联网范围', '已配置的依赖仓库，仅构建缓存'],
     ['仍然限制', '检查时断网，原目录保持不变'],
   ]),
 )}
 ${note('拒绝后保留任务', '不会联网。我会请开发者在原有依赖范围内调整方案。')}
 ${bar(btn('拒绝并调整', 'deny'), main('批准本次构建', 'approve'))}`,
      'compact',
    );
  const quota = n === 14;
  return task(
    `${head(badge('需要你决定', 'warn'), quota ? '审查额度已经用完' : 'Claude Code 更新后需要复验', '优化播放列表加载　·　开发已结束，独立审查尚未开始。')}
 ${note('工作已保存', '候选 6f718d2 和两项检查结果均保留。恢复时会重新核对版本。', 'ok')}
 ${section('为什么停在这里', box(row('warn', 'Claude Code　/　独立审查', quota ? '服务商额度受限，恢复时间未知。' : '版本变化使原只读边界和报告格式认证失效。'), row('lock', 'Codex　/　开发', '本次改动由它完成，不能自行审查。')))}
 ${quota ? note('复验无法恢复额度', '请在原工具中检查登录和额度。额度恢复后可重新核对，也可查看其他合格审查者。') : choice('复验成功后继续本次审查', '只适用于这次请求。复验会消耗模型额度，其他角色不受影响。', 'resume', 'yes', true, 'checkbox')}
 ${bar(textBtn('查看舰队', 'agents'), quota ? main('重新核对额度', 'quota') : main('复验审查角色', 'certify'))}`,
    'compact',
    '228e14d3',
  );
}
function reportView(n) {
  if (n === 21)
    return task(
      `${head('候选 38ba56c　·　保留原报告', '退回修复', '指出仍未满足的行为。修复后会重新运行检查与独立审查。')}
 ${box(choice('连续播放', '第二次应从头播放。', 'issue', 'repeat', true, 'checkbox'), choice('音源切换', '切换后应立即停止旧录音。', 'issue', 'source', false, 'checkbox'))}
 <label>给开发者的反馈<textarea id="comment" rows="4">第二次点击播放后没有声音，请补一条连续点击的回归用例。</textarea></label>
 ${note('继续沿用当前范围', '如果需要增加文件或改变验收标准，请单独修订契约。')}
 ${bar(textBtn('取消', 19), main('确认退回修复', 'rework'))}`,
      'compact',
    );
  const bad = n === 20;
  return task(
    `${head(`${badge(bad ? '不能入队' : '等你验收', bad ? 'warn' : 'ok')} <span>候选 38ba56c　·　契约 v3</span>`, goal(), bad ? '当前证据还不能支持交付。代码已经保留。' : '播放结束会回到起点，切换录音会移除旧监听。未改动录音采集和评分。')}
 ${!bad ? '<p class="early">独立审查要求 L2，实际 L3　·　无豁免　·　尚未入队</p>' : ''}
 ${bad ? note('缺少一次执行回执，审查独立性也未达到要求', '本次要求 L3，当前只有 L2。需要不同模型族的审查，并补齐切换录音的测试证据。', 'no') : ''}
 <div class="split"><div>
 ${section('验收结果', box(row('ok', '同一段录音连续播放两次', '回归测试 · playback.test.ts:24'), row(bad ? 'warn' : 'ok', '切换后不再播放旧音源', bad ? '未取得执行记录，不能确认已运行。' : '回归测试 · playback.test.ts:48'), row('ok', '保留录音采集和评分逻辑', '独立审查 · 无相关改动')))}
 ${section('建议你看这里', box(row('search', '留意切换瞬间有没有残留声音', 'src/audio/usePlayback.ts:42', link('查看代码', 'code'))))}
 ${fold('全部改动　·　3 个文件　+59 −9', diffFiles())}</div>
 <aside class="inspector">${section('本次交付依据', box(row('ok', '边界与防作弊', '变更范围符合契约'), row('ok', '语义与契约', '3 项行为已核对'), row(bad ? 'warn' : 'ok', '沙箱内测试', bad ? '1 项缺少回执' : '2 项必需检查通过')))}
 ${kv([
   ['独立审查', bad ? '要求 L3 · 实际 L2' : '要求 L2 · 实际 L3'],
   ['例外', '无豁免'],
   ['交付目标', 'main → origin/main'],
 ])}
 ${fold('核对详细证据', `<p>开发者 Codex，审查者 Claude Code。${bad ? '只证实工具不同。' : '已核对运行时模型族不同。'}</p><p>候选树 9bb718d · 检查 v12 · 策略 dd7017e</p>`)}
 </aside></div>
 <div class="decision"><p>${bad ? '缺证据，不能加入合并队列。' : '入队后将复核 main，按项目设置合并并推送到 origin/main。'}</p>${actions(textBtn('暂存到历史', 'archive'), btn('退回修复', 21), btn('加入合并队列', 'enqueue', 'primary', bad))}</div>`,
    'detail',
  );
}
function mergeView(n) {
  const records = {
    22: [
      '合并队列',
      '正在核对目标分支',
      '入队已确认。目标分支前进后，将基于新版本重新验证。',
      'wait',
    ],
    23: [
      '需要你决定',
      '找不到目标分支 main',
      '原目标已重命名或移除。队首已暂停，后面的任务会等待。',
      'warn',
    ],
    24: [
      '需要你决定',
      '本仓库缺少提交身份',
      '目标分支已恢复。提交前还需要为此仓库设置 Git 邮箱。',
      'warn',
    ],
    25: [
      '本地待同步',
      '远端已收到，本地仍有改动',
      '本机有尚未保存到提交的文件。请先处理自己的改动，Baton 会再次核对能否安全快进。',
      'warn',
    ],
    26: [
      '推送失败',
      '本地已合并，远端未更新',
      '远端明确拒绝了本次推送。请先在原工具中恢复认证，再重试同一提交。',
      'no',
    ],
    27: ['交付完成', '已合并并推送到 main', '远端已确认收到提交，本地目标分支也已同步。', 'ok'],
  };
  const [label, title, desc, i] = records[n];
  const block = n === 23 || n === 24,
    queued = n === 22;
  const guide =
    n === 23
      ? '请在仓库中恢复原目标。若要改用其他分支，请先移出队列，再单独修改目标并重新授权。'
      : '请在当前仓库补齐 user.email。Baton 不会替你写入 Git 配置。';
  const status = queued ? '正在核对' : block ? '已暂停' : '已确认';
  return shell(
    '合并队列',
    `${head(`${badge(label, i)} <span>条目 MQ-104　·　${goal()}</span>`, title, desc)}
 ${block ? note('如何恢复', guide) : ''}
 ${
   queued || block
     ? section(
         '当前顺序',
         box(
           row(i, '01　' + goal(), '候选 38ba56c　·　目标 main', badge(status)),
           row('time', '02　统一练习页间距', '等待第 1 项完成', badge('排队中')),
         ),
       )
     : section(
         '交付记录',
         box(
           row('ok', '已同意入队', '10:26　·　候选 38ba56c'),
           row('ok', '已生成合并提交', '10:27　·　压缩提交 e81b976'),
           row(
             n === 26 ? 'no' : 'ok',
             n === 26 ? '远端拒绝推送' : '远端已收到',
             'origin/main　·　' + (n === 26 ? '认证失败' : 'e81b976'),
           ),
           row(
             n === 25 ? 'warn' : 'ok',
             n === 25 ? '本地分支仍待同步' : '本地 main 已同步',
             n === 25 ? '当前 41b7d30，是 e81b976 的祖先。' : 'e81b976',
           ),
         ),
       )
 }
 ${queued ? note('正常推进，无需操作', '仅在写入开始前可以移出。目标变化时，旧检查不能批准新的代码。') : ''}
 ${n === 25 ? note('不需要再次推送', '只检查本地引用、索引和文件。不能安全前进时保留现场。') : ''}
 ${n === 26 ? note('只重试推送', '重读远端与原提交，禁止强制推送。') : ''}
 ${n === 27 ? note('后续观察仍在进行', '尚未收到远端 CI 结果。交付完成不代表后续检查已通过。') : ''}
 ${fold(
   '核对目标和交付依据',
   kv([
     ['项目', escapeHTML(state.project)],
     ['目标', 'main → origin/main'],
     ['契约', 'v3 · 检查 v12'],
     ['原候选', '38ba56c'],
   ]),
 )}
 ${queued ? bar(btn('移出队列', 'withdraw'), main('回到今天', 11)) : block ? bar(textBtn('移出队列', 'withdraw'), main('重新检查', 'retryMerge')) : n === 25 ? bar(main('重新检查本地', 'sync')) : n === 26 ? bar(main('重试推送', 'push')) : bar(textBtn('查看交付依据', 'receipt'), main('回到今天', 11))}
 `,
    'compact',
    'MQ-104',
  );
}
function externalView(n) {
  if (n === 28)
    return shell(
      '检查已有改动',
      `${head(badge('只读', 'lock'), '要检查哪些改动？', '检查在隔离副本中进行。不会修改当前工作区、暂存区或任何分支。')}
 <div class="split"><div>
 ${section('选择来源', box(choice('本地分支　·　fix/replay', '固定到提交 c2bf021，与所选基线比较。', 'source', 'branch', state.source === 'branch'), choice('工作区选区　·　扩展版', '逐文件选择工作树或暂存版本。', 'source', 'tree', state.source === 'tree')))}
 <label>比较基线<select id="base"><option>main · 61f7ab2</option><option ${state.base.startsWith('release') ? 'selected' : ''}>release · 6f02b31</option></select></label>
 <div id="sourceFiles">${sourceFiles()}</div></div>
 <aside class="inspector">${section(
   '运行范围',
   kv([
     ['项目', escapeHTML(state.project)],
     ['检查', '项目检查 v12 · 2 项'],
     ['审查', 'Claude Code · 只读'],
     ['写入', '仅隔离副本'],
     ['交付权限', '无'],
   ]),
 )}
 ${note('会使用本机审查工具', '将选定内容提交给已配置的审查模型，可能产生用量。不会提交或推送改动。')}</aside></div>
 ${bar(textBtn('取消', 11), main(state.intent === '修好' ? '核对并建立修复草稿' : '确认并开始检查', 'inspect'))}`,
      'detail',
    );
  if (n === 29)
    return shell(
      '只读检查',
      `${externalHead('正在检查固定快照', '你可以继续编辑原文件。本次结论只对应开始检查时选中的内容。')}
 ${progress(['确定来源', '固定快照', '运行检查', '只读审查', '报告'], 2)}
 ${box(row('ok', '已核对来源', `基线 ${escapeHTML(state.base)}　·　来源 c2bf021`), row('ok', '隔离副本已准备', '2 个文件，原目录未写入'), row('wait', '播放器回归检查', '类型检查已通过'), row('dot', 'Claude Code 只读审查', '等待检查结果'))}
 ${bar(textBtn('取消检查', 'cancelCheck'), main('回到今天', 11))}`,
      'compact',
    );
  const changed = n === 31,
    good = n === 33;
  return shell(
    '检查报告',
    `${externalHead(changed ? '来源已有新改动' : good ? '本次检查未发现问题' : '发现 1 个可复现的问题', changed ? '旧报告仍对应 c2bf021。当前分支已移动，不能将它用于新的改动。' : good ? '所选测试均通过。作者信息不足，仍无法证明审查独立性。' : '第二次点击播放后进度仍停在末尾，用户听不到声音。')}
 ${changed ? note('请重新选择检查范围', '原提交 c2bf021　→　当前 77eda67。报告只保留作历史参考。', 'warn') : ''}
 <div class="split"><div>${section('检查结果', box(row('ok', '类型检查', '离线执行 · 通过'), row(good ? 'ok' : 'no', '播放器回归测试', good ? '已执行 18 项，均通过。' : '已执行 18 项，17 项通过，1 项失败。'), row(good ? 'warn' : 'ok', '审查记录', good ? '作者证据不足，只能提供参考意见。' : 'Claude Code · 已排除原作者')))}
 ${
   good
     ? section(
         '仍需留意',
         note('未覆盖真实设备上的音频输出', '自动化只验证播放状态，未验证实际听感。'),
       )
     : section(
         '问题位置',
         `<div class="snippet"><b>src/audio/player.ts　·　71–73</b><pre>71   if (player.ended) {
72     return
73   }</pre><p>播放结束后直接返回，未将当前位置归零。</p></div>`,
       )
 }
 ${fold('查看所选改动', incomingFiles())}</div>
 <aside class="inspector">${section(
   '这份报告的范围',
   kv([
     ['比较基线', escapeHTML(state.base)],
     ['来源', good ? 'fix/replay · 77eda67' : 'fix/replay · c2bf021'],
     ['纳入', '2 个文件'],
     ['未纳入', '工作区、忽略文件'],
     ['检查集合', 'v12'],
   ]),
 )}
 ${note('只读报告没有合并权限', '如需修改，须另建任务并重新获得完整验收证据。', 'lock')}</aside></div>
 ${bar(textBtn('标为已阅', 'read'), changed || good ? main('重新选择改动', 28) : main('帮我修好', 32))}`,
    'detail',
    good ? 'IN-026' : 'IN-024',
  );
}
function sourceFiles() {
  return state.source === 'branch'
    ? section('2 个文件　·　+19 −3', incomingFiles()) +
        '<p>不包含工作区、未跟踪文件和忽略文件。</p>'
    : section(
        '选择文件版本',
        box(
          choice(
            'src/audio/player.ts　·　暂存版本',
            '不带入尚未暂存的本地调整。',
            'fileVersion',
            'staged',
            true,
          ),
          choice(
            'src/audio/player.ts　·　工作树版本',
            '同一路径只使用一种版本。',
            'fileVersion',
            'working',
          ),
          choice(
            'tests/playback.test.ts',
            '未跟踪文件，明确选中后才纳入。',
            'extra',
            'test',
            false,
            'checkbox',
          ),
        ),
      ) + note('已排除忽略文件与越界链接', '最终清单需重新核对后才能提交。');
}
function onboarding(n) {
  const err = n === 36;
  if (n === 35)
    return shell(
      '添加项目',
      `${head(badge('已连接仓库', 'ok'), '只准备这次需要的内容', `已保留目标「${goal()}」。${state.intent === '检查' ? '只读检查无需配置推送和开发角色。' : '准备完毕后回到草稿，不会自动启动。'}`)}
 ${section('已检测', box(row('ok', 'Git 仓库 · Libitu', '当前分支 main，仓库可读取。'), row('ok', 'Claude Code · 已有审查认证', '只读权限已验证'), ...(state.intent === '检查' ? [] : [row('ok', 'Codex · 已有开发认证', '预计可组成独立审查组合')])))}
 ${section('需要你确认', box(...(state.intent === '检查' ? [] : [choice('交付到 main', '入队后按项目设置推送到 origin/main。', 'target', 'main', true, 'checkbox')]), choice('试跑并核对两项检查', 'npm run typecheck　·　npm run test:audio。在隔离环境内断网执行。', 'trial', 'yes', true, 'checkbox')))}
 ${fold('稍后设置　·　可选', '<p>项目知识、模型偏好和系统通知可以进入设置后再配置。这里不导入资料、不启动联网构建。</p>')}
 ${bar(textBtn('跳过，保存草稿', 'hold'), main('确认并试跑', 'setup'))}`,
      'compact',
    );
  return `<div class="onboard"><div class="top">${brand}</div><main class="compact">
 ${face(61)}${head('添加本机项目', err ? '没有获得这个目录的访问权限' : '先从一件事开始', err ? '你可以只授权希望使用的仓库。刚才写下的目标会保留。' : '先选择本机 Git 仓库，Baton 将自动识别必要设置。')}
 ${err ? note('未读取受限目录', '可以使用系统文件选择器重新选择，或者填写你有权访问的路径。', 'warn') : ''}
 ${section('项目', box(row('folder', 'Libitu', '~/Documents/Libitu', btn(err ? '重新选择' : '选择其他', 'choose'))))}
 ${err ? '<label>仓库路径<input id="repo" value="~/Documents/Libitu"></label>' : ''}
 ${section('你想完成什么？', `${modes()}<textarea id="first" aria-label="第一个目标" rows="3">${goal()}</textarea>`)}
 ${note('先核对，再执行', '选择仓库不会启动 Agent、运行测试或推送代码。')}
 ${bar(err ? textBtn('返回', 34) : '', main(err ? '检查所选路径' : '继续', 'first'))}</main></div>`;
}
function view(n) {
  if (n <= 6) return entryView(n);
  if (n <= 10 || n === 32) return draftView(n);
  if (n === 11 || n === 18) return today(n);
  if (n === 12) return running();
  if (n <= 17) return issueView(n);
  if (n <= 21) return reportView(n);
  if (n <= 27) return mergeView(n);
  if (n <= 33) return externalView(n);
  return onboarding(n);
}
