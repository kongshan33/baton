import type { MouseEvent } from 'react';

/**
 * Close a modal `<dialog>` when the user clicks its backdrop.
 *
 * Checks `e.target === e.currentTarget` and verifies pointer coordinates fall
 * outside `getBoundingClientRect()` so both padded and unpadded `<dialog>`
 * elements work reliably, while ignoring synthetic keyboard clicks
 * (`clientX === 0 && clientY === 0`). In unlaid-out test environments (such as
 * jsdom where `getBoundingClientRect()` is 0×0), `e.target === e.currentTarget`
 * is sufficient to close.
 */
export function closeOnBackdropClick(e: MouseEvent<HTMLDialogElement>, onClose: () => void): void {
  if (e.target !== e.currentTarget) return;
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    onClose();
    return;
  }
  if (e.clientX === 0 && e.clientY === 0) return;
  const inside =
    e.clientX >= rect.left &&
    e.clientX <= rect.right &&
    e.clientY >= rect.top &&
    e.clientY <= rect.bottom;
  if (!inside) onClose();
}
