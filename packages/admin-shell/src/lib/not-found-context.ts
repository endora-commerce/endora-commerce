import { createContext, useContext, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

/** Tells the shell which path the routed content answered "not found" on, or that it left it. */
export type NotFoundPathSetter = (update: (current: string | null) => string | null) => void;

/** Provided by the shell around the routed content; without a shell, reporting is a no-op. */
export const NotFoundPathContext = createContext<NotFoundPathSetter | null>(null);

/**
 * Called by the not-found page (issue #3214): a route whose module is off, or whose permission the
 * administrator lacks, still has a sidebar entry the breadcrumb is derived from. The trail must
 * not name a screen that is not there.
 */
export function useReportNotFound(): void {
  const set = useContext(NotFoundPathContext);
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    if (set === null) return undefined;
    set(() => pathname);
    return (): void => set((current) => (current === pathname ? null : current));
  }, [set, pathname]);
}
