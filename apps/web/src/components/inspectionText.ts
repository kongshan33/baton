import { tr } from '../i18n';
import type { InspectionPlan } from '../types';

// The server binds the complete definition digest into its label. Keep it
// available in details without repeating 64 characters for each progress row.
export function inspectionCheckLabel({ id, label }: InspectionPlan['checks'][number]) {
  if (!label) return id;
  const short = label.replace(/ · [a-f0-9]{64}$/, '');
  return short.endsWith(' · ' + id) ? short : label;
}

const explanations = new Map<string, [string, string]>([
  ['commit_only', ['仅检查已提交的内容', 'Only committed changes are included']],
  ['binary_review_unavailable', ['无法审查二进制内容', 'Binary content cannot be reviewed']],
  ['sandbox_unavailable', ['无法确认离线隔离，已跳过', 'Could not verify offline isolation']],
  ['checker_runtime_unavailable', ['离线检查环境不可用', 'The offline runtime is unavailable']],
  ['checker_unavailable', ['未取得有效的执行结果', 'No valid check result was received']],
  [
    'inspection_check_unavailable',
    ['无法核对本次检查条件', 'Could not confirm check prerequisites'],
  ],
  ['dependency_cache_missing', ['尚未准备好离线依赖', 'Offline dependencies are unavailable']],
  ['lockfile_missing', ['缺少依赖锁文件', 'Missing dependency lockfile']],
  ['lockfile_unsupported', ['无法使用此依赖锁文件', 'Unsupported dependency lockfile']],
  ['timeout', ['执行超时', 'Timed out']],
  ['interrupted', ['执行中断', 'Interrupted']],
  ['output_limit', ['输出超过限制', 'Output limit exceeded']],
  [
    'inspection_tree_changed',
    [
      '隔离副本与快照不一致，已停止检查。',
      'The private copy differs from the snapshot. The inspection stopped.',
    ],
  ],
  [
    'inspection_interrupted',
    ['执行已中断，请重新选择改动。', 'The run was interrupted. Reselect the changes.'],
  ],
  [
    'inspection_preparation_failed',
    [
      '无法准备隔离目录，请核对来源和权限。',
      'Check the source and permissions for the private directory.',
    ],
  ],
  [
    'inspection_materialization_failed',
    ['无法从所选提交创建隔离副本。', 'Could not build a private copy of the selected commit.'],
  ],
  [
    '原生审查暂未开放，当前驱动无法隔离宿主凭据或按检查清除审查输入',
    [
      '原生审查暂未开放，当前驱动无法隔离宿主凭据或按检查清除审查输入。',
      'Native review is unavailable. The driver cannot isolate host credentials or erase inputs per inspection.',
    ],
  ],
  [
    '无法核验全部改动作者，不能证明审查独立',
    ['无法核实作者，审查独立性未知。', 'Authorship is unverified. Review independence is unknown.'],
  ],
  [
    '二进制差异未覆盖审查',
    ['含二进制文件，检查覆盖受限。', 'Binary files limit inspection coverage.'],
  ],
]);

export function inspectionExplanation(value: string) {
  const message = explanations.get(value);
  return message ? tr(...message) : value;
}
