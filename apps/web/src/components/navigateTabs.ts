import type { KeyboardEvent } from 'react';

/** Activate the adjacent enabled tab using the same path as a pointer click. */
export function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const { key } = event;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]:enabled'),
  );
  const current = tabs.findIndex((tab) => tab === event.target);
  if (current < 0) return;
  event.preventDefault();
  let next = (current + (key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
  if (key === 'Home') next = 0;
  if (key === 'End') next = tabs.length - 1;
  tabs[next].focus();
  if (current !== next) tabs[next].click();
}
