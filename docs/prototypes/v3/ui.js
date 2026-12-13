const $ = (s) => document.querySelector(s);
const param = new URLSearchParams(location.search);
const escapeHTML = (str) =>
  String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const sample = '修复录音无法再次播放的问题';
const state = {
  goal: sample,
  intent: '完成',
  later: false,
  resolved: false,
  reply: '',
  changes: '',
  draft: false,
  reviewed: false,
  submitted: false,
  external: false,
  project: 'Libitu',
  source: 'branch',
  running: false,
  inspecting: false,
  stopping: false,
  base: 'main · 61f7ab2',
  returned: false,
  merged: false,
  archived: false,
};
let current = 1;
const iconPaths = {
  home: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  inbox: 'M2 13 6 4h12l4 9v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Zm0 0h6l1 3h6l1-3h6',
  merge:
    'M6 8v9M3.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0m0 13a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M15.5 18.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M18 16v-3Q18 9 14 9H9',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  agent: 'M8 4h8l5 4v9l-5 4H8l-5-4V8ZM8.5 10v4m7-4v4M12 4V1',
  settings:
    'M4 7h8m5 0h3M4 17h3m5 0h8M12 7a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M7 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
  bell: 'M5 10a7 7 0 0 1 14 0v3l2 4H3l2-4Zm5 10q2 3 4 0',
  tick: 'm5 12 4 4L19 6',
  ok: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M8 12l3 3 5-6',
  warn: 'M11 4 2 19a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1L13 4q-1-2-2 0M12 9v4m0 3v.2',
  no: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M9 9l6 6m0-6-6 6',
  info: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M12 11v5m0-9v.2',
  time: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M12 7v5l3 2',
  right: 'm9 5 7 7-7 7',
  down: 'm6 9 6 6 6-6',
  chev: 'm8 9 4-4 4 4M8 15l4 4 4-4',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  send: 'M12 20V4m-7 7 7-7 7 7',
  menu: 'M3 5h18M3 12h18M3 19h18',
  plus: 'M4 12h16M12 4v16',
  file: 'M14 2H5v20h14V7l-5-5v6h5M9 12h6M9 16h4',
  folder: 'M3 5h6l3 3h9v12H3ZM3 11h18',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Zm-4 6v1a7 7 0 0 0 14 0v-1M12 19v3',
  link: 'm8 12 5-5a4 4 0 1 1 6 6l-3 3m0-4-5 5a4 4 0 0 1-6-6l3-3',
  lock: 'M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0v3m-4 5v2',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  box: 'm12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5m-9 5v10',
  close: 'M5 5l14 14M5 19 19 5',
  dot: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  wait: 'M12 3a9 9 0 1 1-9 9',
};
const icon = (name, size = 18) =>
  `<svg class="ic ${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPaths[name]}"/></svg>`;
const brand = `<span class="brand"><i class="logo"></i>Baton</span>`;
const face = (size = 48) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 72 72" aria-hidden="true"><rect x="8" y="10" width="56" height="56" rx="16" fill="#1a1a1a"/><circle cx="54" cy="20" r="3.2" fill="#eee"/><g fill="white"><rect x="23" y="30" width="7" height="13" rx="3.5"/><rect x="42" y="30" width="7" height="13" rx="3.5"/></g></svg>`;
const goal = () => escapeHTML(state.goal);
const to = (dest) => (typeof dest === 'number' ? `data-to="${dest}"` : `data-act="${dest}"`);
const btn = (text, dest, kind = '', disabled = false) =>
  `<button class="btn ${kind}" ${to(dest)} ${disabled ? 'disabled' : ''}>${text}</button>`;
const main = (text, dest) => btn(text, dest, 'primary');
const textBtn = (text, dest) => btn(text, dest, 'ghost');
const ib = (name, label, dest, cls = '') =>
  `<button class="ib ${cls}" ${to(dest)} title="${label}" aria-label="${label}">${icon(name)}</button>`;
const badge = (label, i = '') => `<span class="badge">${i ? icon(i, 14) : ''}${label}</span>`;
const actions = (...items) => `<div class="actions">${items.join('')}</div>`;
const bar = (...items) => `<div class="bar">${actions(...items)}</div>`;
const note = (title, body = '', i = 'info') =>
  `<div class="note">${icon(i, 19)}<div><b>${title}</b>${body ? `<p>${body}</p>` : ''}</div></div>`;
const row = (i, title, desc = '', end = '') =>
  `<div class="row">${i ? icon(i, 18) : ''}<div class="grow"><b>${title}</b>${desc ? `<p>${desc}</p>` : ''}</div>${end}</div>`;
const box = (...rows) => `<div class="box">${rows.join('')}</div>`;
const section = (name, body, count = '') =>
  `<section><h2>${name}${count !== '' ? `<small>${count}</small>` : ''}</h2>${body}</section>`;
const fold = (title, content, open = false) =>
  `<details ${open ? 'open' : ''}><summary>${title}${icon('down', 16)}</summary><div>${content}</div></details>`;
const kv = (data) =>
  `<dl>${data.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const head = (context, title, desc = '') =>
  `<header class="title"><div class="context">${context}</div><h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</header>`;
const link = (title, dest) =>
  `<button class="go" ${to(dest)}>${title}${icon('right', 14)}</button>`;
const choice = (title, desc, name, value, selected = false, type = 'radio') =>
  `<label class="option"><input type="${type}" name="${name}" value="${value}" ${selected ? 'checked' : ''}><span><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</span></label>`;
const progress = (labels, at) =>
  `<ol class="track">${labels.map((s, i) => `<li class="${i < at ? 'past' : i === at ? 'now' : ''}"><span>${i < at ? icon('tick', 14) : i + 1}</span>${s}</li>`).join('')}</ol>`;
const nav =
  () => `${brand}<button class="select" data-act="project">${icon('box', 16)}<b>${escapeHTML(state.project)}</b>${icon('chev', 15)}</button>
<p>工作区</p>${[
    ['home', '今天', 11],
    ['merge', '合并队列', 22],
    ['list', '全部任务', 'history'],
  ]
    .map(
      ([i, t, n]) =>
        `<button ${to(n)} class="${(n === 22 ? current >= 22 && current <= 27 : n === 11 && (current < 22 || current >= 28)) ? 'active' : ''}">${icon(i)}${t}</button>`,
    )
    .join(
      '',
    )}<p>平台</p><button data-act="agents">${icon('agent')}Agent 舰队</button><button data-act="settings">${icon('settings')}设置</button>`;
const shell = (
  page,
  content,
  layout = '',
  id = '',
) => `<div class="shell"><aside class="side">${nav()}<div class="foot">今日已交付　${state.merged ? 3 : 2} <span>·</span> 人工介入　3</div></aside>
<div class="space"><div class="top">${ib('menu', '打开侧栏', 'nav', 'hamb')}<strong>${page}</strong>${id ? `<small>/</small><code>${id}</code>` : ''}<div class="grow"></div>${ib('bell', '跨项目收件箱', 17, 'notify')}</div>
<main class="${layout}">${content}</main></div></div>`;
const task = (content, layout = '', id = 'b7304e26') => shell('任务详情', content, layout, id);
const checks = () => [
  '录音结束后，可以从头连续播放两次',
  '切换录音时停止上一段，不串音',
  '保留录音和评分的现有行为',
];
const modes = () =>
  `<div class="segments">${['完成', '检查', '修好'].map((m) => `<button aria-pressed="${state.intent === m}" data-mode="${m}">帮我${m}</button>`).join('')}</div>`;
const composer = (
  value = '',
  quick = false,
) => `<div class="composer">${modes()}<textarea id="input" rows="2" aria-label="任务目标" placeholder="写下你想完成的事…">${value}</textarea>
<div id="clip"></div><div class="tools">${quick ? ib('plus', '添加上下文', 'attach') : ib('plus', '手工填写契约', 'manual')}${quick ? '' : `${ib('link', '导入讨论', 'import')}${ib('mic', '本机听写', 'mic')}`}<div class="grow"></div>${quick ? '<kbd>↵</kbd>' : ''}${main('交给 Baton ' + icon('send', 15), 'submit')}</div></div>`;
const desktop = (inside, type = '') =>
  `<div class="desk ${type}"><div class="os"><span>◆</span><b>Baton</b><span class="optional">文件　编辑　窗口　帮助</span><div class="grow"></div><button data-to="2" aria-label="Baton 菜单栏"><i class="logo"></i></button>${icon('search', 15)}<span>12月13日　10:24</span></div><div class="deskbody">${inside}</div></div>`;
const diffFiles = () =>
  box(
    row('file', 'src/audio/player.ts', '播放完成后重置播放位置', '<code>+18 −6</code>'),
    row('file', 'src/audio/usePlayback.ts', '切换音源时释放旧监听', '<code>+9 −3</code>'),
    row('file', 'tests/playback.test.ts', '连续播放与切换回归', '<code>+32 −0</code>'),
  );
const infoBlock = () =>
  kv([
    ['项目', escapeHTML(state.project)],
    ['基线', 'main · 61f7ab2'],
    ['开发', 'Codex'],
    ['独立审查', 'Claude Code'],
    ['检查集合', 'v12 · 2 项'],
    ['交付', 'main → origin/main'],
  ]);
const incomingFiles = () =>
  box(
    row('file', 'src/audio/player.ts', '调整播放结束回调', '<code>+8 −3</code>'),
    row('file', 'tests/playback.test.ts', '增加播放状态用例', '<code>+11 −0</code>'),
  );
const externalHead = (title, desc) =>
  head(
    `${badge('只读检查', 'lock')} <span>${current === 33 ? 'IN-026' : 'IN-024'}　·　fix/replay</span>`,
    title,
    desc,
  );
