import { api } from '/client.js';
const $ = (id) => document.getElementById(id);
let identity,
  selected = null,
  stream,
  project = '',
  cursor = 0;
function safe(fn) {
  return async (e) => {
    e?.preventDefault();
    $('error').textContent = '';
    try {
      await fn(e);
    } catch (x) {
      $('error').textContent = x.message;
    }
  };
}
function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(parent, label, fn) {
  const b = node('button', label);
  b.type = 'button';
  b.onclick = safe(fn);
  parent.append(b);
}
function canManage() {
  return ['owner', 'coordinator'].includes(identity.role);
}
let lastDetail,
  detailVersion = 0;
async function detail() {
  if (!selected) return;
  const taskId = selected,
    version = ++detailVersion;
  const f = await api('tasks_get', { taskId });
  if (version !== detailVersion || selected !== taskId) return;
  const signature = JSON.stringify([
    f.task.id,
    f.task.version,
    f.task.scope,
    f.task.acceptance,
    f.requests,
    f.attempts,
    f.candidates,
    f.reviews,
    f.findings,
    f.relation,
  ]);
  if (lastDetail === signature) return;
  lastDetail = signature;
  const target = $('detail');
  target.replaceChildren(
    node('strong', f.task.goal),
    node('p', f.task.phase + ' · ' + f.task.status),
    node('small', f.task.id),
  );
  for (const r of f.requests.filter((r) => r.status === 'open')) {
    const approvalCandidate = r.question?.match(
      /^Human acceptance required for candidate (\S+)$/,
    )?.[1];
    const form = document.createElement('form'),
      label = node('label', r.prompt ?? r.question ?? '需要你的答复'),
      input = document.createElement('textarea'),
      b = node('button', approvalCandidate ? '确认人工验收' : '提交答复');
    if (!canManage() || (approvalCandidate && identity.role !== 'owner')) {
      target.append(node('p', label.textContent));
      continue;
    }
    if (approvalCandidate) label.textContent = '候选 ' + approvalCandidate + ' 的人工验收依据';
    input.required = true;
    label.append(input);
    form.append(label, b);
    form.onsubmit = safe(async () => {
      if (approvalCandidate) {
        await api('tasks_approve', { taskId, candidateId: approvalCandidate, source: input.value });
      } else await api('tasks_answer', { taskId, requestId: r.id, text: input.value });
      await refresh();
    });
    target.append(form);
  }
  if (canManage() && f.task.status === 'DRAFT') {
    button(target, '定义范围与验收', async () => {
      const scope = prompt('修改范围', f.task.scope);
      if (!scope) return;
      const value = prompt('验收条件，以换行分隔', f.task.acceptance.join('\n'));
      if (!value) return;
      await api('tasks_define', {
        taskId,
        scope,
        acceptance: value.split('\n').filter(Boolean),
      });
      await detail();
    });
    button(target, '启动草稿', async () => {
      await api('tasks_start', { taskId });
      await refresh();
    });
  }
  if (canManage() && f.task.status === 'WAITING_INPUT')
    button(target, '继续推进', async () => {
      await api('tasks_resume', { taskId });
      await refresh();
    });
  if (canManage() && !['DONE', 'CANCELLED', 'FAILED'].includes(f.task.status))
    button(target, '取消任务', async () => {
      await api('tasks_cancel', { taskId });
      await refresh();
    });
  target.append(node('h2', '执行与验收'));
  for (const a of f.attempts)
    target.append(node('p', a.phase + ' · ' + a.driver.name + ' · ' + a.status));
  for (const r of f.reviews) {
    target.append(node('strong', r.integrationId + ' 审查 · ' + (r.output?.verdict ?? '待确认')));
    for (const a of r.output?.acceptance_results ?? [])
      target.append(node('p', a.status + ' · ' + a.id));
  }
  for (const finding of f.findings)
    target.append(
      node(
        'p',
        finding.status + ' · ' + finding.path + ':' + finding.line + ' · ' + finding.impact,
      ),
    );
  const evidence = document.createElement('details');
  evidence.append(
    node('summary', '查看详细证据'),
    node(
      'pre',
      JSON.stringify(
        {
          attempts: f.attempts,
          candidates: f.candidates,
          reviews: f.reviews,
          findings: f.findings,
          relation: f.relation,
        },
        null,
        2,
      ),
    ),
  );
  target.append(evidence);
}
async function refresh() {
  if (!project) return;
  const tasks = await api('tasks_list', { projectId: project });
  $('tasks').replaceChildren();
  for (const t of tasks) {
    const card = node('div', '');
    card.className = 'card';
    card.append(node('strong', t.goal), node('small', t.phase + ' · ' + t.status));
    button(card, '查看', async () => {
      selected = t.id;
      if (canManage()) await api('context_bind', { contextId: 'web', taskId: selected });
      await detail();
    });
    $('tasks').append(card);
  }
  await detail();
  if (!canManage()) return;
  const ms = await api('messages_list', { projectId: project });
  $('pending').replaceChildren();
  for (const m of ms.filter((m) => m.status === 'pending')) {
    const card = node('div', m.text);
    card.className = 'card';
    card.append(node('small', m.reason));
    button(card, '归入当前任务', async () => {
      if (!selected) throw Error('请先选择任务');
      await api('messages_route', { messageId: m.id, taskId: selected });
      await refresh();
    });
    $('pending').append(card);
  }
  await memories();
}
async function memories(query) {
  let rows;
  if (query !== undefined) {
    if (!selected) throw Error('请先选择任务');
    rows = (await api('memory_search', { taskId: selected, query })).map((entry) => ({ entry }));
  } else rows = await api('memory_list', { projectId: project });
  $('memories').replaceChildren();
  for (const { entry: m } of rows) {
    const c = node('div', '');
    c.className = 'card';
    c.append(
      node('strong', m.kind ?? '经验'),
      node('small', m.status ?? m.state),
      node('p', m.content),
      node('small', (m.source ?? m.environment ?? '') + ' · ' + (m.roles ?? []).join(', ')),
    );
    if (identity.role === 'owner' && (m.status ?? m.state) !== 'deleted') {
      for (const [op, label] of [
        ['correct', '编辑'],
        ['deprecate', '弃用'],
        ['delete', '删除'],
        ...(m.status === 'proposed' ? [['activate', '采纳']] : []),
      ])
        button(c, label, async () => {
          let content;
          if (op === 'correct') {
            content = prompt('更正知识', m.content);
            if (!content) return;
          }
          if (
            op === 'delete' &&
            !confirm('删除管理副本并暂停受影响执行？原生会话和备份不会自动删除。')
          )
            return;
          await api('memory_change', { id: m.id, operation: op, content });
          await refresh();
        });
    }
    $('memories').append(c);
  }
}
function connect() {
  stream?.close();
  cursor = Number(sessionStorage.getItem('cursor:' + identity.id + ':' + project) ?? 0);
  stream = new EventSource('/events?projectId=' + encodeURIComponent(project) + '&after=' + cursor);
  stream.onopen = () => {
    $('connection').textContent = '已连接 · 后台运行中';
  };
  stream.onerror = () => {
    $('connection').textContent = '连接恢复中…';
  };
  stream.onmessage = safe(async (e) => {
    const x = JSON.parse(e.data);
    cursor = x.cursor;
    sessionStorage.setItem('cursor:' + identity.id + ':' + project, String(cursor));
    $('events').prepend(node('li', x.cursor + ' · ' + x.kind));
    while ($('events').children.length > 30) $('events').lastChild.remove();
    await refresh();
  });
}
async function boot() {
  identity = await api('identity');
  $('retention').textContent = identity.retention;
  $('login').hidden = true;
  $('workspace').hidden = false;
  for (const id of ['submit', 'message', 'pending-title', 'knowledge']) $(id).hidden = !canManage();
  $('memory').hidden = identity.role !== 'owner';
  const projects = await api('projects_list');
  $('project').replaceChildren();
  for (const p of projects) {
    const o = node('option', p.name);
    o.value = p.id;
    $('project').append(o);
  }
  const params = new URLSearchParams(location.search);
  project = projects.find((p) => p.id === params.get('project'))?.id ?? projects[0]?.id ?? '';
  $('project').value = project;
  selected = null;
  const taskId = params.get('task');
  if (taskId && project) {
    const task = await api('tasks_get', { taskId });
    if (task.task.projectId === project) {
      selected = taskId;
      if (['owner', 'coordinator'].includes(identity.role))
        await api('context_bind', { contextId: 'web', taskId });
    }
  }
  $('today-link').href = '/?project=' + encodeURIComponent(project);
  await refresh();
  if (project) connect();
  if (selected) $('detail').focus();
}
$('login-form').onsubmit = safe(async (e) => {
  const input = e.target.elements.token;
  const r = await fetch('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: input.value }),
  });
  input.value = '';
  if (!r.ok) throw Error((await r.json()).error);
  await boot();
});
$('submit').onsubmit = safe(async (e) => {
  const d = new FormData(e.target);
  const t = await api('tasks_submit', {
    projectId: project,
    inputId: crypto.randomUUID(),
    goal: d.get('goal'),
    scope: d.get('scope'),
    acceptance: d.get('acceptance').split('\n').filter(Boolean),
    start: true,
  });
  selected = t.id;
  e.target.reset();
  await refresh();
});
$('message').onsubmit = safe(async (e) => {
  const f = e.target;
  if (f.elements.bind.checked && !selected) throw Error('请先选择任务，或取消发送到当前任务');
  const m = await api('messages_send', {
    projectId: project,
    inputId: crypto.randomUUID(),
    text: f.elements.text.value,
    ...(f.elements.bind.checked ? { taskId: selected } : {}),
  });
  f.elements.text.value = '';
  if (m.status === 'followup') selected = m.taskId;
  await refresh();
});
$('memory').onsubmit = safe(async (e) => {
  await api('memory_create', { projectId: project, content: e.target.elements.content.value });
  e.target.reset();
  await memories();
});
$('search').onsubmit = safe(async (e) => memories(e.target.elements.query.value));
$('refresh').onclick = safe(refresh);
$('project').onchange = safe(async () => {
  project = $('project').value;
  history.replaceState(null, '', '/workspace?project=' + encodeURIComponent(project));
  $('today-link').href = '/?project=' + encodeURIComponent(project);
  selected = null;
  lastDetail = null;
  $('detail').textContent = '请选择任务';
  $('events').replaceChildren();
  await refresh();
  connect();
});
$('logout').onclick = safe(async () => {
  stream?.close();
  await fetch('/logout', { method: 'POST' });
  location.reload();
});
boot().catch((e) => {
  if (e.status !== 401) $('error').textContent = e.message;
});
