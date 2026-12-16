import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useI18n } from '../i18n';
import { TaskRouting } from './TaskRouting';
import type { RunningTaskDetail } from '../types';
import type { RunningCheckpoint } from './RunningView';
import type { TaskReportData } from './ReportView';
import { AttemptBudget } from './AttemptBudget';
import { DetailBranch, DetailCode, DetailCopy, DetailFold } from './TaskDetail';
import { formatTaskDuration, formatTaskTime, type JournalTarget } from './TaskJournal';
import d from './TaskDetail.module.css';

const CHECKPOINT_STATUS_LABEL: Record<RunningCheckpoint['status'], [string, string]> = {
  ok: ['正常', 'OK'],
  missing: ['缺失', 'Missing'],
  pending: ['记录中', 'Pending'],
  deleted: ['已清理', 'Deleted'],
};

interface Props {
  detail?: Partial<RunningTaskDetail>;
  report: TaskReportData;
  branch?: string | null;
  criteria: Map<string, string>;
  target?: JournalTarget;
  onDiff?: () => void;
}

export function ReportInfo({ detail, report, branch, criteria, target, onDiff }: Props) {
  const { tr, locale } = useI18n();
  const task = detail?.task;
  const candidate = detail?.candidates?.find(
    (c) => c.id === report.candidateId && c.specVersion === report.specVersion,
  );
  const missing = tr('未记录', 'Not recorded');
  const checkpoints = useQuery({
    queryKey: ['checkpoints', report.taskId, task?.projectId],
    enabled: !!task?.projectId,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<RunningCheckpoint[]>('checkpoint_list', { taskId: report.taskId }, signal),
  });
  const records =
    !checkpoints.error && checkpoints.isFetchedAfterMount
      ? (checkpoints.data?.filter((row) => row.taskId === report.taskId) ?? [])
      : [];
  return (
    <>
      <DetailFold
        icon="doc"
        title={tr('任务契约', 'Contract')}
        sub={tr(
          `v${report.specVersion} · ${criteria.size} 条验收条件`,
          `v${report.specVersion} · ${criteria.size} criteria`,
        )}
        open={target === 'contract'}
      >
        <dl className={d.dataList}>
          <div>
            <dt>{tr('目标', 'Goal')}</dt>
            <dd>{task?.goal || report.title}</dd>
          </div>
          <div>
            <dt>{tr('允许修改', 'Scope')}</dt>
            <dd>{task?.scopePaths?.join(' · ') || task?.scope || missing}</dd>
          </div>
          <div>
            <dt>{tr('保持不变', 'Invariants')}</dt>
            <dd>
              {task?.invariants?.map((row) => (
                <p key={row.id}>
                  <DetailCode>{row.id}</DetailCode> {row.text}{' '}
                  {!row.confirmedBy && tr('待确认', 'Pending confirmation')}
                </p>
              )) ?? missing}
            </dd>
          </div>
          <div>
            <dt>{tr('风险', 'Risk')}</dt>
            <dd>
              {task?.riskLevel === 'high'
                ? tr('高风险', 'High')
                : task?.riskLevel === 'standard'
                  ? tr('标准', 'Standard')
                  : missing}
            </dd>
          </div>
          <div>
            <dt>{tr('目标分支', 'Target branch')}</dt>
            <dd>
              <DetailBranch name={branch} fallback={missing} />
            </dd>
          </div>
        </dl>
        {[...criteria].map(([id, text]) => (
          <p key={id}>
            <DetailCode>{id}</DetailCode> {text}
          </p>
        ))}
      </DetailFold>
      <DetailFold
        icon="branch"
        title={tr('工作区与候选', 'Workspace and candidate')}
        sub={report.candidateId?.slice(0, 10) ?? tr('无候选记录', 'No candidate recorded')}
        open={target === 'workspace'}
      >
        <dl className={d.dataList}>
          <div>
            <dt>{tr('任务编号', 'Task ID')}</dt>
            <dd>
              <span className={d.copyGroup}>
                <DetailCode>{report.taskId}</DetailCode>
                <DetailCopy value={report.taskId} label={tr('任务编号', 'task ID')} />
              </span>
            </dd>
          </div>
          <div>
            <dt>{tr('目标分支', 'Target branch')}</dt>
            <dd>
              <DetailBranch name={branch} fallback={missing} copyable />
            </dd>
          </div>
          <div>
            <dt>{tr('任务分支', 'Task branch')}</dt>
            <dd>
              <DetailBranch name={detail?.branch} fallback={missing} copyable />
            </dd>
          </div>
          <div>
            <dt>{tr('工作树', 'Worktree')}</dt>
            <dd>
              {task?.workspace ? (
                <span className={d.copyGroup}>
                  <code>{task.workspace}</code>
                  <DetailCopy value={task.workspace} label={tr('工作树路径', 'worktree path')} />
                </span>
              ) : (
                missing
              )}
            </dd>
          </div>
          <div>
            <dt>{tr('起点提交', 'Base commit')}</dt>
            <dd>
              {candidate?.base || detail?.baseCommit ? (
                <span className={d.copyGroup}>
                  <code>{candidate?.base ?? detail?.baseCommit}</code>
                  <DetailCopy
                    value={(candidate?.base ?? detail?.baseCommit)!}
                    label={tr('起点提交', 'base commit')}
                  />
                </span>
              ) : (
                missing
              )}
            </dd>
          </div>
          <div>
            <dt>{tr('本次候选', 'Candidate')}</dt>
            <dd>
              {report.candidateId ? (
                <span className={d.copyGroup}>
                  <code>{report.candidateId}</code>
                  <DetailCopy value={report.candidateId} label={tr('候选编号', 'candidate ID')} />
                </span>
              ) : (
                missing
              )}
            </dd>
          </div>
          {candidate?.tree && (
            <div>
              <dt>{tr('候选树', 'Candidate tree')}</dt>
              <dd>
                <span className={d.copyGroup}>
                  <code>{candidate.tree}</code>
                  <DetailCopy value={candidate.tree} label={tr('候选树哈希', 'candidate tree')} />
                </span>
              </dd>
            </div>
          )}
        </dl>
        {onDiff && (
          <button className={d.link} type="button" onClick={onDiff}>
            {tr('核对改动差异', 'Review changes')}
          </button>
        )}
      </DetailFold>
      <TaskRouting detail={detail} open={target === 'routing'} />
      <DetailFold
        icon="wait"
        title={tr('时间与执行预算', 'Time and attempts')}
        sub={report.durationLabel}
        open={false}
      >
        {task && (
          <dl className={d.dataList}>
            {Number.isFinite(task.spentMs) && (
              <div>
                <dt>{tr('累计用时', 'Time used')}</dt>
                <dd>{formatTaskDuration(task.spentMs, locale)}</dd>
              </div>
            )}
            {Number.isFinite(task.maxMs) && (
              <div>
                <dt>{tr('总时限', 'Time limit')}</dt>
                <dd>
                  {tr(
                    `${Math.floor(task.maxMs / 60000)} 分钟`,
                    `${Math.floor(task.maxMs / 60000)} min`,
                  )}
                </dd>
              </div>
            )}
            {detail?.attemptBudget && (
              <div>
                <dt>{tr('执行次数', 'Attempts')}</dt>
                <dd>
                  <AttemptBudget budget={detail.attemptBudget} />
                </dd>
              </div>
            )}
            {task.repairRounds != null && (
              <div>
                <dt>{tr('修复轮次', 'Repair rounds')}</dt>
                <dd>
                  {task.repairRounds} / {task.maxRepairs}
                </dd>
              </div>
            )}
          </dl>
        )}
        {report.usageLabel || (!task && missing)}
      </DetailFold>
      <DetailFold
        icon="layers"
        title={tr('检查点', 'Checkpoints')}
        sub={
          checkpoints.isFetching
            ? tr('读取中…', 'Loading…')
            : checkpoints.error
              ? missing
              : records.length
        }
        open={target === 'checkpoints'}
      >
        {records.map((row) => (
          <p key={row.n} className={d.copyGroup}>
            <DetailCode>#{row.n}</DetailCode>
            <span>
              {formatTaskTime(row.createdAt)} ·{' '}
              {CHECKPOINT_STATUS_LABEL[row.status]
                ? tr(...CHECKPOINT_STATUS_LABEL[row.status])
                : row.status}
            </span>
            {row.commit ? (
              <>
                <DetailCode>{row.commit.slice(0, 8)}</DetailCode>
                <DetailCopy value={row.commit} label={tr('检查点提交', 'checkpoint commit')} />
              </>
            ) : (
              row.reason && <span>{row.reason}</span>
            )}
          </p>
        ))}
        {!records.length && !checkpoints.isFetching && (
          <p>
            {checkpoints.error
              ? tr('无法核实检查点。', 'Cannot verify checkpoints.')
              : tr('尚无检查点记录。', 'No checkpoints recorded.')}
          </p>
        )}
      </DetailFold>
    </>
  );
}
