import type { ReactNode, Ref } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { allTasksUrl } from '../model';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import m from '../styles/motion.module.css';
import type {
  TodayDraft,
  TodayNeed,
  TodayProcessing,
  TodayProjection,
  TodayResult,
  TodaySection,
  TodayViewControl,
} from '../types';
import { Empty } from './Empty';
import { DecisionDeck } from './NeedsYou';
import { ProcessingRow } from './RunningTasks';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  DocumentIcon,
  DraftIcon,
  WarningOutlineIcon,
} from './StatusIcons';
import s from './TodaySections.module.css';

export type RenderTodayView = (
  control: TodayViewControl,
  options?: { compact?: boolean },
) => ReactNode;

interface ListProps {
  projection: TodayProjection;
  onMore: (section: TodaySection) => void;
  loading?: TodaySection | null;
  disabled?: boolean;
  onResult: (item: TodayResult) => void;
  renderView?: RenderTodayView;
}
interface Props extends ListProps {
  headingRef?: Ref<HTMLHeadingElement>;
  onNeed: (item: TodayNeed, href: string) => void;
  onDraft: (row: TodayDraft) => void;
  onProcessing: (row: TodayProcessing) => void;
  onHistory: () => void;
  onImport?: () => void;
  onInspect?: () => void;
}

function Group({
  list,
  section,
  title,
  headingRef,
  bare,
  children,
}: {
  list: ListProps;
  section: TodaySection;
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  bare?: boolean;
  children: ReactNode;
}) {
  const { tr } = useI18n();
  const count = list.projection.counts[section];
  const page = list.projection.sections[section];
  if (count === 0) return null;
  const id =
    section === 'decisions' ? 'h-needs' : section === 'processing' ? 'h-run' : 'h-' + section;
  return (
    <section className={s.group} aria-labelledby={id}>
      <h2 id={id} ref={headingRef} tabIndex={-1}>
        {title}
        <span className={cx(s.count, section === 'decisions' && s.countWarn)}>{count}</span>
      </h2>
      {page?.items.length ? (
        bare ? (
          children
        ) : (
          <ul className={s.list}>{children}</ul>
        )
      ) : (
        <p className={a.callout} role="status">
          {tr('列表未加载，请刷新。', 'List unavailable. Refresh to retry.')}
        </p>
      )}
      {page?.nextCursor && (
        <button
          type="button"
          className={b.ghostCompact}
          disabled={list.disabled || !!list.loading}
          onClick={() => list.onMore(section)}
        >
          {list.loading === section ? tr('加载中…', 'Loading…') : tr('加载更多', 'Load more')}
        </button>
      )}
    </section>
  );
}

function ResultRow({ item, list }: { item: TodayResult; list: ListProps }) {
  const { tr } = useI18n();
  const inspection = item.kind === 'inspection';
  const invalid = !inspection && item.invalidReason;
  return (
    <li className={s.row}>
      {inspection ? <DocumentIcon /> : invalid ? <WarningOutlineIcon /> : <CheckCircleIcon />}
      <div className={s.entry}>
        <div className={s.content}>
          <strong>{item.title}</strong>
          <p>
            {[
              inspection && tr('检查报告 · 只读', 'Read-only inspection report'),
              item.summary !== item.title && item.summary !== invalid && item.summary,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {invalid && <p className={s.invalid}>{invalid}</p>}
        </div>
        <div className={s.actions}>
          {item.view && list.renderView?.(item.view, { compact: true })}
          <button
            type="button"
            className={s.open}
            disabled={list.disabled}
            onClick={() => list.onResult(item)}
          >
            {inspection || invalid ? tr('查看', 'View') : tr('验收', 'Review')}
            <ChevronRightIcon />
          </button>
        </div>
      </div>
    </li>
  );
}

export function SavedResults(list: ListProps) {
  const { tr } = useI18n();
  if (!list.projection.counts.saved) return null;
  return (
    <div className={s.saved}>
      <Group
        list={list}
        section="saved"
        title={tr('暂存结果和已阅报告', 'Saved results and read reports')}
      >
        {list.projection.sections.saved?.items.map((item) => (
          <ResultRow key={item.key} item={item} list={list} />
        ))}
      </Group>
    </div>
  );
}

/** Structured section skeleton matching Today's stacked deck and list card geometry. */
export function TodayLoading() {
  const { tr } = useI18n();
  return (
    <div className={s.sections} role="status">
      <span className={m.srOnly}>{tr('正在加载今天的事项…', 'Loading today’s items…')}</span>
      <div className={s.skelGroup} aria-hidden="true">
        <span className={s.skelHeading} />
        <div className={s.skelDeck}>
          <div className={s.skelLayer} />
          <div className={s.skelCard}>
            <div className={s.skelCardHead}>
              <span className={s.skelBadge} />
              <span className={s.skelTitle} />
            </div>
            <span className={s.skelSub} />
            <div className={s.skelCardActs}>
              <span className={s.skelPrimary} />
              <span className={s.skelGhost} />
            </div>
          </div>
        </div>
      </div>
      <div className={s.skelGroup} aria-hidden="true">
        <span className={s.skelHeadingShort} />
        <div className={s.skelList}>
          {[0, 1].map((index) => (
            <div key={index} className={s.skelRow}>
              <span className={s.skelIcon} />
              <div className={s.skelLines}>
                <span className={index === 0 ? s.skelLineWide : s.skelLineMid} />
                <span className={s.skelLineSub} />
              </div>
              <span className={s.skelAction} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Pages and totals come from a single project snapshot. Opening a row never changes a view. */
export function TodaySections(props: Props) {
  const { tr } = useI18n();
  const { projection, headingRef, onNeed, onDraft, onProcessing, onImport, disabled } = props;
  const { counts, sections } = projection;
  const first = (['decisions', 'acceptance', 'processing', 'drafts'] as const).find(
    (section) => counts[section] > 0,
  );
  return (
    <div className={s.sections}>
      {disabled && (
        <div className={s.syncing} role="status">
          <span className={m.srOnly}>{tr('正在核对最新事项…', 'Checking for updates…')}</span>
          <span className={m.activity} aria-hidden="true" />
        </div>
      )}
      <Group
        list={props}
        section="drafts"
        title={tr('继续草稿', 'Continue drafting')}
        headingRef={first === 'drafts' ? headingRef : undefined}
      >
        {sections.drafts?.items.map((item) => (
          <li key={item.key} className={s.row}>
            <DraftIcon />
            <div className={s.entry}>
              <div className={s.content}>
                <strong>{item.title}</strong>
                {item.summary !== item.title && <p>{item.summary}</p>}
              </div>
              <button
                type="button"
                className={s.open}
                disabled={disabled}
                onClick={() => onDraft(item)}
              >
                {tr('继续', 'Continue')}
                <ChevronRightIcon />
              </button>
            </div>
          </li>
        ))}
      </Group>
      <Group
        list={props}
        section="decisions"
        title={tr('需要你决定', 'Needs your decision')}
        headingRef={first === 'decisions' ? headingRef : undefined}
        bare
      >
        <DecisionDeck
          items={sections.decisions?.items ?? []}
          totalCount={counts.decisions}
          totalCards={counts.decisionCards}
          disabled={disabled}
          onNeed={onNeed}
          renderView={props.renderView}
        />
      </Group>
      <Group
        list={props}
        section="acceptance"
        title={tr('等你验收', 'Ready for review')}
        headingRef={first === 'acceptance' ? headingRef : undefined}
      >
        {sections.acceptance?.items.map((item) => (
          <ResultRow key={item.key} item={item} list={props} />
        ))}
      </Group>
      <Group
        list={props}
        section="processing"
        title={tr('正在处理', 'In progress')}
        headingRef={first === 'processing' ? headingRef : undefined}
      >
        {sections.processing?.items.map((row) => (
          <ProcessingRow key={row.key} row={row} disabled={disabled} onProcessing={onProcessing} />
        ))}
      </Group>
      {!first && !disabled && (
        <Empty
          className={s.empty}
          icon={
            <svg
              width="24"
              height="24"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 17 8 5h16l5 12v9H3zM3 17h8l2 4h6l2-4h8" />
            </svg>
          }
        >
          <h2 tabIndex={-1} ref={headingRef}>
            {tr('没有需要你决定的事', 'No decisions waiting')}
          </h2>
          {props.onInspect ? (
            <>
              <p>
                {tr(
                  '已经写好代码了？选择两个本地分支，检查已提交的改动。',
                  'Already wrote the code? Compare commits on two local branches.',
                )}
              </p>
              <button type="button" className={b.secondary} onClick={props.onInspect}>
                {tr('检查已有改动', 'Check existing changes')}
              </button>
            </>
          ) : (
            onImport && (
              <>
                <p>
                  {tr(
                    '已经有方案了？粘贴讨论摘要，先整理成草稿。',
                    'Have a plan? Turn discussion notes into a draft.',
                  )}
                </p>
                <button
                  type="button"
                  className={b.secondary}
                  aria-haspopup="dialog"
                  onClick={onImport}
                >
                  {tr('从讨论创建草稿', 'Draft from notes')}
                </button>
              </>
            )
          )}
        </Empty>
      )}
      <a
        className={s.history}
        href={allTasksUrl(projection.projectId)}
        onClick={(event) => {
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey ||
            event.button !== 0
          )
            return;
          event.preventDefault();
          props.onHistory();
        }}
      >
        {counts.saved > 0 &&
          tr(`暂存和已阅 ${counts.saved} · `, `${counts.saved} saved or read · `)}
        {tr('全部任务 →', 'All tasks →')}
      </a>
    </div>
  );
}
