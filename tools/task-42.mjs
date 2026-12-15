// Read-only task cards. Ownership lives in the runbook, product scope in the three specs.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');
const git = (...args) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const specs = 'docs/internals/specs/coordinator-command-center/';
const book = 'docs/internals/parallel-42.md';
const gallery = 'docs/prototypes/v3/';
const guide = read(book);
const handoff = read('TASK.md');
const requirements = read(specs + 'requirements.md');
const design = read(specs + 'design.md');
const tasks = read(specs + 'tasks.md');
const prototype = read(gallery + 'README.md');

function expect(ok, message) {
  if (!ok) throw new Error(message);
}

function section(source, start, end = /^## /m) {
  const pos = source.indexOf('\n' + start);
  expect(pos >= 0, '缺少文档条目 ' + start);
  const content = source.slice(pos + 1);
  const stop = content.slice(start.length).search(end);
  return (stop < 0 ? content : content.slice(0, start.length + stop)).trim();
}

const operations = new Map();
const stages = new Map();
const milestones = Array.from({ length: 7 }, (_, i) => i + 1);

function loadPlan() {
  const steps = new Set();
  for (let n = 1; n <= 8; n++) {
    const id = '42.' + n;
    const detail = section(tasks, '<a id="task-42-' + n + '">', /^(?:<a id=|## |\*\*验证安排)/m);
    const row = detail.match(/^- \[[ xX]\] \*\*.+$/m)?.[0];
    expect(row?.includes('**' + id + ' ') && row.includes('R' + (35 + n)), id + ' 的需求映射有误');
    for (const [, step] of detail.matchAll(/^  - \*\*(42\.\d+\.\d+)\*\*/gm)) {
      expect(step.startsWith(id + '.') && !steps.has(step), '子项归属或编号有误 ' + step);
      steps.add(step);
    }
    stages.set(id, {
      row,
      detail,
      rule: section(requirements, '### Requirement ' + (35 + n) + ':', /^#{2,3} /m),
      design: section(design, '### 42.' + Math.min(n, 7) + ' ', /^#{2,3} /m),
    });
  }

  const assigned = new Set();
  const rows = section(guide, '## 逐条操作卡').split('\n');
  for (const line of rows) {
    if (!/^\| [A-Z]\d? \|/.test(line)) continue;
    const [, code, ids, action, exit] = line.split('|').map((field) => field.trim());
    expect(action && exit && !operations.has(code), '缺失或重复的操作 ' + code);
    for (const id of ids.split(' ')) {
      expect(steps.has(id), code + ' 引用了未知子项 ' + id);
      assigned.add(id);
    }
    operations.set(code, { ids: ids.split(' '), line, action, exit });
  }
  for (const line of section(guide, '## 例外指令').split('\n')) {
    const code = line.match(/执行 42 ([SPX])\b/)?.[1];
    if (code) operations.set(code, { ids: [], line, action: line.split('|')[3].trim() });
  }
  const codes = ['A0', ...milestones.flatMap((n) => [...'ABCDI'].map((r) => r + n)), ...'VTLFSPX'];
  for (const code of codes) expect(operations.has(code), '缺少操作 ' + code);
  for (const id of steps) expect(assigned.has(id), '无人负责 ' + id);
  expect(steps.size === 22 && operations.size === codes.length, '子项或操作总数有变化，请更新分工');

  const images = [...prototype.matchAll(/\(screens\/desktop\/([\w-]+)\.png\)/g)].map((m) => m[1]);
  expect(images.length === 48 && new Set(images).size === 48, '原型索引应有 48 个不同画面');
  for (let i = 1; i <= 36; i++) expect(images.includes(String(i).padStart(2, '0')), '缺少屏 ' + i);
  for (const view of ['desktop', 'mobile']) {
    const dir = 'screens/' + view + '/';
    const files = readdirSync(root + gallery + dir);
    for (const name of images) {
      const file = name + '.png';
      expect(
        files.includes(file) && prototype.includes('(' + dir + file + ')'),
        '缺少原图或索引 ' + dir + file,
      );
    }
  }
  return images;
}

const shared = [
  'AGENTS.md',
  'TASK.md',
  'PROJECT.md',
  'README.md',
  'CHANGELOG.md',
  'DECISIONS.md',
  'docs/README.md',
  'docs/internals',
  'docs/decisions',
  'docs/prototypes',
  'docs/reports/p6/42',
  'docs/reports/p7/42',
  'tools/task-42.mjs',
  'apps/server/src/store/merge-blocks.ts',
  'apps/server/tests/fixtures/merge-recovery.ts',
  'apps/server/tests/fixtures/draft-handoff.ts',
  'apps/server/tests/fixtures/today.ts',
  'apps/server/tests/fixtures/resolve-action.ts',
  'apps/server/tests/fixtures/inspection.ts',
  'apps/server/tests/fixtures/inspection-repair.ts',
  'apps/server/tests/fixtures/wizard-first.ts',
  'apps/server/tests/unit/wizard-first.test.ts',
  'apps/server/tests/unit/inspection-contract.test.ts',
  'apps/server/tests/unit/resolve-action.test.ts',
  'apps/server/tests/unit/today-shared.test.ts',
  'apps/server/tests/unit/draft-handoff.test.ts',
  'apps/server/tests/unit/service.test.ts',
  'apps/server/tests/unit/migrations.test.ts',
  'package.json',
  'package-lock.json',
  'apps/server/package.json',
  'apps/web/package.json',
  ...[
    'domain/types',
    'domain/report-version',
    'store/today-views',
    'server/today-shared',
    'agents/integrations',
    'store/recovery',
    'core/operations',
    'store/inspections',
    'store/wizard-first',
    'server/wizard-first',
    'server/inspections',
    'server/recovery-bridge',
    'server/fleet',
    'server/resolve-action',
    'server/task-stop',
    'store/migrations',
    'store/store',
    'core/core',
    'server/access',
    'server/draft-handoff',
    'server/draft-prefill',
    'server/app',
    'server/server',
    'server/schemas',
    'server/auth',
    'server/permissions',
    'server/types',
  ].map((p) => 'apps/server/src/' + p + '.ts'),
];

function dispatch(text) {
  const values = [...text.matchAll(/^\*\*42 调度\*\*\s+(\S+)\s*$/gm)];
  expect(values.length === 1, 'TASK.md 应有一条 42 调度记录');
  return values[0][1];
}

function verifyLane(code, branch, release) {
  expect(/^[BCD][1-7]$/.test(code), '--ready 只用于 B、C、D 的写入和交付前核对');
  expect(/^r[1-7]\.[1-9]\d*$/.test(release) && release[1] === code[1], '本轮尚未发布或已经结束');
  const prefix = 'codex/42-' + release + '-';
  expect(
    branch === prefix + code[0].toLowerCase(),
    '工作分支不符，应为 ' + prefix + code[0].toLowerCase(),
  );
  const integrator = 'refs/heads/codex/42-integration';
  const base = git('rev-parse', '--verify', 'refs/heads/' + prefix + 'base^{commit}');
  const current = git('rev-parse', '--verify', integrator + '^{commit}');
  expect(dispatch(git('show', current + ':TASK.md')) === release, 'A 已切换版本，请核对最新交接');
  for (const ref of ['HEAD', current]) {
    expect(git('merge-base', base, ref) === base, ref + ' 不含本轮发布提交');
  }
  const protectedPaths = [...shared];
  if (!code.startsWith('C')) protectedPaths.push('apps/web');
  else protectedPaths.push('apps/server');
  if (!['D2', 'D3'].includes(code)) protectedPaths.push('apps/macos');
  if (code === 'B2')
    protectedPaths.push('apps/server/src/workflow/propose.ts', 'apps/server/src/cli/mcp.ts');
  if (code === 'D2')
    protectedPaths.push(
      'apps/server/src/workflow/contract.ts',
      'apps/server/src/workflow/routing-facts.ts',
    );
  if (code === 'B3')
    protectedPaths.push(
      'apps/server/src/server/menubar-status.ts',
      'apps/server/src/server/notify.ts',
    );
  if (code === 'D3')
    protectedPaths.push(
      'apps/server/src/server/today.ts',
      'apps/server/src/server/needs-you.ts',
      'apps/server/src/workflow/report.ts',
      'apps/server/src/workflow/report-actions.ts',
    );
  if (code === 'B4')
    protectedPaths.push(
      'apps/server/tests/fixtures/recovery-entry.ts',
      'apps/server/tests/unit/recovery-entry.test.ts',
    );
  if (code === 'D4')
    protectedPaths.push(
      'apps/server/src',
      'apps/server/tests/fixtures/recovery-workflow.ts',
      'apps/server/tests/unit/recovery-workflow.test.ts',
    );
  if (/[567]$/.test(code)) {
    // In this round both server lanes add files. Include untracked paths and both ends of renames.
    const allowed = {
      B5: /^apps\/server\/(src\/(workflow|workspace)\/inspection(-[a-z0-9-]+)?\.ts|tests\/(fixtures\/inspection-workflow|unit\/inspection-workflow\.test)\.ts)$/,
      C5: /^apps\/web\//,
      D5: /^apps\/server\/tests\/(fixtures\/inspection-readonly|unit\/inspection-readonly\.test)\.ts$/,
      B6: /^apps\/server\/(src\/workspace\/inspection-selection(-[a-z0-9-]+)?\.ts|tests\/(fixtures\/inspection-selection|unit\/inspection-selection\.test)\.ts)$/,
      C6: /^apps\/web\/src\//,
      D6: /^apps\/server\/(src\/workflow\/linked-repair(-[a-z0-9-]+)?\.ts|tests\/(fixtures\/linked-repair|unit\/linked-repair\.test)\.ts)$/,
      B7: /^apps\/server\/(src\/projects\/(wizard(-[a-z0-9-]+)?|repo|discover|picker|recent(-sessions|-worker)?)\.ts|tests\/(fixtures\/wizard-onboarding|unit\/(wizard-onboarding|p6-import)\.test)\.ts)$/,
      C7: /^apps\/web\/src\//,
      D7: /^(apps\/server\/tests\/(fixtures\/journeys-42(-[a-z0-9-]+)?|unit\/journeys-42(-[a-z0-9-]+)?\.test)\.ts|docs\/reports\/p6\/42-verification\/(matrix\.md|observations\.csv|calculation\.md))$/,
    }[code];
    const paths = new Set(
      [
        git('diff', '--name-only', '--no-renames', base),
        git('diff', '--cached', '--name-only', '--no-renames', base),
        git('ls-files', '--others', '--exclude-standard'),
      ]
        .flatMap((lines) => lines.split('\n'))
        .filter(Boolean),
    );
    const conflicts = [...paths].filter((path) => !allowed.test(path));
    expect(!conflicts.length, '超出本轮分工，交 A 处理 X\n' + conflicts.join('\n'));
  }
  const changed = [
    git('diff', '--name-only', base, '--', ...protectedPaths),
    git('diff', '--cached', '--name-only', base, '--', ...protectedPaths),
    git('ls-files', '--others', '--exclude-standard', '--', ...protectedPaths),
    git('diff', '--name-only', base, current, '--', ...shared),
  ].filter(Boolean);
  expect(!changed.length, '共享文件或其他线的目录偏离基线，交 A 处理 X\n' + changed.join('\n'));
  return '本轮分支与共享基线一致  ' + base + '。仍须审阅实际差异与权限边界。';
}

function show() {
  const [, , request, flag, ...extra] = process.argv;
  const code = request?.toUpperCase();
  const ready = flag === '--ready';
  expect(!extra.length && (!flag || ready), '用法 node tools/task-42.mjs [操作码] [--ready]');
  const images = loadPlan();
  const branch = git('branch', '--show-current');
  const release = dispatch(handoff);
  const card = operations.get(code);
  expect(!code || card, '未知操作码。运行 node tools/task-42.mjs 查看索引');
  const title = '# 任务 42 ' + (code ?? '并行操作索引') + ' · 调度 ' + release;
  const head = [branch || '分离 HEAD', git('rev-parse', 'HEAD')].join('  ');
  const status = ready
    ? verifyLane(code, branch, release)
    : '只读预览。未派发、未改动、未执行测试。支线写入或交付前使用本线操作码和 --ready。';
  const pending = git('status', '--porcelain', '--', ...shared);
  const parts = [
    title,
    head,
    status,
    pending && '共享文件尚有未提交内容。先核对差异，从 HEAD 新建工作区不会带走这些改动。',
    section(handoff, '## 任务 42 并行交接'),
  ];
  if (!card) {
    parts.push(
      'R36～R43 · 22 个子项 · 36 屏和 12 个展开状态 · 桌面与窄屏共 96 张原图',
      release === 'planned'
        ? '先发给 A  执行 42 A0'
        : '已建立工作记录，请按当前断点接续。用 S 查进度。',
      '查询单卡  node tools/task-42.mjs B1\n核对支线  node tools/task-42.mjs B1 --ready',
      section(guide, '| 轮次与交付目标', /^\*\*更少手工操作/m),
      '其他指令  S 查询  P 暂停  X 处理接口变化  ·  恢复时重读原卡\n手册  ' + book,
    );
    return parts;
  }

  const round = Number(code[1]);
  const selected = new Set(card.ids.map((id) => id.slice(0, 4)));
  parts.push(
    '## 只执行 ' + code + '  ' + card.ids.join('、'),
    card.action,
    card.exit && '交付条件  ' + card.exit,
    '## 全局路径和逐项出口索引',
    section(requirements, '| 用户正在做的事', /^### Requirement /m),
    [...stages.values()].map((stage) => stage.row).join('\n'),
    section(prototype, '| 建议走读'),
    section(read('docs/internals/architecture.md'), '### 主线必须保留的边界', /^### /m),
    section(guide, '### 共同约定'),
    round && section(guide, '### 第 ' + round + ' 轮', /^#{2,3} /m),
    milestones.includes(round) && read('docs/reports/p6/42/round-' + round + '.md'),
    '以下是原始要求。只实现本卡分工，其他内容用于理解前因后果。',
  );
  const screenIds = new Set();
  const designs = new Set();
  for (const id of selected) {
    const stage = stages.get(id);
    parts.push(
      stage.rule,
      stage.detail.replace(/^  - \*\*(42\.\d+\.\d+)\*\*/gm, (line, step) =>
        card.ids.includes(step) ? '> 本卡涉及 ' + line.slice(4) : line,
      ),
    );
    designs.add(stage.design);
    if (id === '42.8') {
      if (code === 'D7' || code === 'I7')
        for (const name of images) screenIds.add(name.slice(0, 2));
      continue;
    }
    for (const [, first, last] of stage.row.split('· 屏 ')[1].matchAll(/(\d\d)(?:～(\d\d))?/g)) {
      for (let i = Number(first); i <= Number(last ?? first); i++)
        screenIds.add(String(i).padStart(2, '0'));
    }
  }
  if (code === 'C7') for (const id of ['07', '28', '32']) screenIds.add(id);
  const focus = images.filter((name) => screenIds.has(name.slice(0, 2)));
  parts.push(
    ...designs,
    '原型  ' + gallery + 'README.md · ' + gallery + 'walkthrough.html',
    focus.length &&
      '对应原图  ' +
        gallery +
        'screens/{desktop,mobile}/\n' +
        focus.map((i) => i + '.png').join(' '),
    '主规格  ' + specs + '{requirements,design,tasks}.md 的任务 42 部分',
    '操作依据  ' + book,
    code === 'A0' && section(guide, '### A0 先保证', /^### /m),
    round && code.startsWith('A') && section(guide, '### A1～A7', /^### /m),
    round && code.startsWith('I') && section(guide, '### I1～I7', /^### /m),
    code === 'X' && section(guide, '### 接口改变时用 X'),
    ['V', 'T'].includes(code)
      ? section(guide, '## 验证预算')
      : section(guide, '## 验证预算', /^\*\*四次定向验证/m),
    section(guide, '| 时点 | 用例作者')
      .split('\n')
      .find((row) => row.startsWith('| ' + code + ' ')),
    section(guide, '## 交接与恢复'),
    '本次范围  ' + code + '  ' + card.action,
  );
  return parts;
}

try {
  console.log(show().filter(Boolean).join('\n\n'));
} catch (error) {
  console.error('无法核对任务 42。' + error.message);
  process.exitCode = 1;
}
