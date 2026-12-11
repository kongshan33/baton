import { useCallback, useEffect, useState } from 'react';
import { tr, type Locale } from '../i18n';
import { buildConsolePageUrl } from '../navigate';
/** The five regions of the page (R13.8). */
export type View = 'tasks' | 'needs' | 'merge' | 'report' | 'agents';
export const views: { id: View; label: string }[] = [
  { id: 'tasks', label: '任务' },
  { id: 'needs', label: '需要你' },
  { id: 'merge', label: '合并队列' },
  { id: 'report', label: '汇报' },
  { id: 'agents', label: 'Agent 舰队' },
];
export function viewLabel(id: View, locale?: Locale): string {
  switch (id) {
    case 'tasks':
      return tr('任务', 'Tasks', locale);
    case 'needs':
      return tr('需要你', 'Needs You', locale);
    case 'merge':
      return tr('合并队列', 'Merge Queue', locale);
    case 'report':
      return tr('汇报', 'Reports', locale);
    case 'agents':
      return tr('Agent 舰队', 'Agent Fleet', locale);
  }
}
const read = (): View => {
  const v = new URLSearchParams(location.search).get('view');
  return views.some((x) => x.id === v) ? (v as View) : 'tasks';
};
/**
 * The selected region, kept in `?view=` so links and the back button work. Switching rewrites the
 * address in place; it never reloads the page or opens a window.
 */
export function useView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>(read);
  useEffect(() => {
    const pop = () => setView(read());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const select = useCallback((next: View) => {
    const params = new URLSearchParams(buildConsolePageUrl({ kind: 'home' }, location.search, ''));
    if (next === 'tasks') params.delete('view');
    else params.set('view', next);
    const query = params.toString();
    history.pushState(null, '', (location.pathname || '/') + (query ? '?' + query : ''));
    setView(next);
  }, []);
  return [view, select];
}
