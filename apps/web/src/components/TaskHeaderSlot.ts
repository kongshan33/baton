import { createContext, useContext, useEffect } from 'react';

/** Detail views put their breadcrumb and actions in the console's existing top bar. */
export const TaskHeaderSlot = createContext<HTMLDivElement | null>(null);

/** Allows inline detours (e.g. Draft -> Settings) to keep the top bar title aligned. */
export const HeaderTitleContext = createContext<((title: string | null) => void) | null>(null);

export function useHeaderTitle(title: string | null) {
  const setTitle = useContext(HeaderTitleContext);
  useEffect(() => {
    if (!setTitle) return;
    setTitle(title);
    return () => setTitle(null);
  }, [setTitle, title]);
}
