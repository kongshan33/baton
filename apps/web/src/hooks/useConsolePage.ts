import { useCallback, useEffect, useState } from 'react';
import { buildConsolePageUrl, readConsolePage, type ConsolePage } from '../navigate';

export function useConsolePage() {
  const [page, setPage] = useState(() => readConsolePage());
  useEffect(() => {
    const pop = () => setPage(readConsolePage());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const openPage = useCallback((next: ConsolePage, replace = false) => {
    const url = buildConsolePageUrl(next);
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    setPage(next);
  }, []);
  return { page, openPage };
}
