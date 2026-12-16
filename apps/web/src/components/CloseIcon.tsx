export interface CloseIconProps {
  size?: number;
  className?: string;
}

/** Shared 16px crisp close (`×`) icon for dialogs, drawers, notices, and toasts. */
export function CloseIcon({ size = 16, className }: CloseIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}
