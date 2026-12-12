/** Read a task from the repository without mutating the worktree or launching a service. */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const specs = 'docs/internals/specs/coordinator-command-center';
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const plan = read(specs + '/tasks.md');
const design = read(specs + '/design.md');
const architecture = read('docs/internals/architecture.md');
const handoff = read('TASK.md');
const rows = [...plan.matchAll(/^- \[([ xX])\] \*\*(41\.\d+) (.+?)\*\*(.*)$/gm)];
const active = rows.find(([, mark]) => mark === ' ')?.[2];

function between(text, begin, end) {
  const i = text.indexOf(begin);
  const j = text.indexOf(end, i + begin.length);
  if (i < 0 || j < 0) throw new Error('找不到文档区间 ' + begin + ' … ' + end);
  return text.slice(i, j).trim();
}

function section(text, id) {
  const start = '#### ' + id + ' ';
  const i = text.indexOf(start);
  if (i < 0 || i !== text.lastIndexOf(start)) throw new Error(id + ' 应有唯一的详细条目');
  return text
    .slice(i)
    .split(/\n(?=#{1,4} |<a id="task-41-)/)[0]
    .trim();
}

function show(request) {
  const match = /^(41\.[1-6])(?:\.[1-9]\d*)?$/.exec(request);
  if (!match) throw new Error('请使用任务 41 的阶段或子项编号，例如 41.2 或 41.2.4');
  const id = match[1];
  const row = rows.find(([, , stage]) => stage === id);
  if (!row) throw new Error('缺少验收行 ' + id);
  const detail = section(plan, id);
  const ids = [...detail.matchAll(/^- \*\*(41\.\d+\.\d+) /gm)].map((item) => item[1]);
  if (request !== id && !ids.includes(request)) throw new Error('没有该子项 ' + request);
  const current = handoff.split('\n')[0].match(/\b41\.\d+\b/)?.[0];
  if (active !== current) throw new Error('TASK.md 与首个未完成阶段不一致，请先核对证据');
  const scope =
    id === active
      ? '当前阶段。先核对断点，复用已完成工作。'
      : row[1] !== ' '
        ? '已签收阶段。按点名范围复查，保留原始报告。'
        : '前置阶段尚未签收。可按明确指令处理指定范围，不代签、不提前切换主线。';
  const selected =
    request === id
      ? '连续完成本阶段所有未完成子项，不逐项等确认，阶段末统一验收。'
      : '本轮只执行 ' + request + '，其余子项仅供参考。保留进度，阶段未结束不跑全量。';
  const card = detail
    .split('\n')
    .map((line) => (line.startsWith('- **' + request + ' ') ? '> 本轮 ' + line.slice(2) : line))
    .join('\n');
  const pointers = [
    'docs/decisions/0027-delivery-first.md',
    'docs/internals/architecture.md#总体架构',
    'docs/internals/baton-target.svg',
    specs + '/requirements.md',
    specs + '/design.md#目标架构的执行契约',
    specs + '/tasks.md#task-41-' + id.slice(-1),
  ];
  return [
    '# ' + request + '   /   主线 ' + (active ?? '全部签收'),
    scope + selected,
    handoff
      .split('\n')
      .find((line) => line.startsWith('**目标**'))
      ?.split('目标和取舍')[0],
    row[0],
    id === active ? between(handoff, '## 下一次从这里开始', '## 交接与遗留事项') : '',
    between(architecture, '## 总体架构', '### 节点与代码的对应'),
    section(design, id),
    card,
    between(plan, '**每次交接**', '<a id="task-41-1">'),
    '开发中只做必要的定向验证。阶段末统一执行一次 npm run check 和 npm test，修复后只复测失败及受影响项。按 AGENTS.md 记录证据，用户明确要求不测试时跳过。',
    '文档入口（仓库根目录）\n' + pointers.join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

try {
  if (process.argv.length > 3) throw new Error('一次读取一个阶段或子项');
  const request = process.argv[2] ?? active;
  console.log(request ? show(request) : '任务 41 已全部签收，请查看 TASK.md 的最新决定。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
