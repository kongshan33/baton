import type { Status } from '../types';
import s from './TodaySections.module.css';

const svgProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

/** Draft task icon (pencil on square) to distinguish editable drafts from read-only reports. */
export function DraftIcon() {
  return (
    <svg {...svgProps} className={s.iconMuted} data-status-icon="draft">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

/** Read-only inspection report document icon with aligned folded corner. */
export function DocumentIcon() {
  return (
    <svg {...svgProps} className={s.iconMuted} data-status-icon="document">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6M9 13h6M9 17h4" />
    </svg>
  );
}

/** Ready-for-review checkmark circle icon. */
export function CheckCircleIcon() {
  return (
    <svg {...svgProps} className={s.check} data-status-icon="ready">
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5.5" />
    </svg>
  );
}

/** Outline warning triangle for stale or invalid results in list rows. */
export function WarningOutlineIcon() {
  return (
    <svg {...svgProps} className={s.iconWarn} data-status-icon="warning">
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

/** Right chevron for compact row actions, matching the 14px stroke icon spec. */
export function ChevronRightIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={s.chevron}
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

/** Processing row status icon covering active, recovering, queued, paused, stopping, and merge queue. */
export function ProcessingIcon({
  status,
  stopPending,
  mergeEntryId,
}: {
  status: Status;
  stopPending: boolean;
  mergeEntryId: string | null;
}) {
  if (stopPending) {
    return (
      <svg {...svgProps} className={s.iconWarn} data-status-icon="stopping">
        <circle cx="12" cy="12" r="9" />
        <rect x="9" y="9" width="6" height="6" rx="1" />
      </svg>
    );
  }
  if (mergeEntryId) {
    return (
      <svg {...svgProps} className={s.iconInk} data-status-icon="merge">
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="6" cy="18" r="2.5" />
        <circle cx="18" cy="18" r="2.5" />
        <path d="M6 8.5v7M18 15.5V13a4 4 0 0 0-4-4H8.5" />
      </svg>
    );
  }
  if (status === 'PAUSED') {
    return (
      <svg {...svgProps} className={s.iconMuted} data-status-icon="paused">
        <circle cx="12" cy="12" r="9" />
        <path d="M10 9v6M14 9v6" />
      </svg>
    );
  }
  if (status === 'RUNNING' || status === 'RECOVERING') {
    return (
      <svg {...svgProps} className={s.processing} data-status-icon="running">
        <circle cx="12" cy="12" r="9" className={s.spinnerTrack} />
        <path d="M12 3a9 9 0 0 1 9 9" />
      </svg>
    );
  }
  return (
    <svg {...svgProps} className={s.iconMuted} data-status-icon="queued">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
