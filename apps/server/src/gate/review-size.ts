import { spawnSync } from 'node:child_process';
export const reviewLimits = { lines: 400, bytes: 65536 };
export const reviewSizeRule = 'gate1.review_size';

function diffArgs(base: string, tree: string, format: string[]) {
  return [
    '--no-replace-objects',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--ignore-submodules=none',
    '--no-color',
    ...format,
    base,
    tree,
    '--',
  ];
}
export function reviewPatchArgs(base: string, tree: string) {
  return diffArgs(base, tree, ['--unified=3']);
}
export function measureReviewDiff(repo: string, base: string, tree: string) {
  const git = (args: string[]) =>
    spawnSync('git', args, { cwd: repo, timeout: 10000, maxBuffer: reviewLimits.bytes + 1 });
  // Also budget the binary patch. The reviewer receives the smaller text representation.
  const patch = git(diffArgs(base, tree, ['--binary', '--full-index', '--unified=3']));
  const bytes = patch.stdout?.length ?? 0;
  if (bytes > reviewLimits.bytes)
    return {
      status: 'FAIL' as const,
      summary: '请拆分任务：冻结 diff 超过 ' + reviewLimits.bytes + ' 字节',
      bytes: Math.max(bytes, reviewLimits.bytes + 1),
      lines: null,
    };
  if (patch.status !== 0)
    return {
      status: 'ERROR' as const,
      summary: '冻结 diff 不可读取，无法核实审查规模',
      bytes: null,
      lines: null,
    };
  const stats = git(diffArgs(base, tree, ['--numstat', '-z']));
  if (stats.status !== 0)
    return { status: 'ERROR' as const, summary: '冻结 diff 行数不可读取', bytes, lines: null };
  let lines = 0;
  for (const entry of stats.stdout.toString().split('\0').filter(Boolean)) {
    const row = /^(\d+|-)\t(\d+|-)\t/.exec(entry);
    if (!row)
      return { status: 'ERROR' as const, summary: '冻结 diff 统计格式无效', bytes, lines: null };
    if (row[1] !== '-') lines += Number(row[1]) + Number(row[2]);
  }
  const over = lines > reviewLimits.lines;
  return {
    status: over ? ('FAIL' as const) : ('PASS' as const),
    summary:
      (over ? '请拆分任务：' : '') +
      '冻结 diff 增删 ' +
      lines +
      '/' +
      reviewLimits.lines +
      ' 行，' +
      bytes +
      '/' +
      reviewLimits.bytes +
      ' 字节',
    bytes,
    lines,
  };
}
