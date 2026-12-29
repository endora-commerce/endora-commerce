import type { ReactNode } from 'react';
import { cn } from '../lib/utils.js';

export interface DetailSidebarLayoutProps {
  /** The sidebar beside the content, or `null` while nothing fills it. */
  sidebar: ReactNode;
  /** The screen's main content — its record tabs. */
  children: ReactNode;
  /** Classes of the grid, drawn only while there is a sidebar: a screen's own gap. */
  className?: string;
}

/**
 * A detail screen's tabs alone, or the tabs and a sidebar beside them (issue
 * #1452, UX audit DS-20) — the order, quote request and project screens. In DOM
 * order the sidebar follows the tabs, so the main content comes first on a
 * narrow screen.
 *
 * **One element tree with and without a sidebar** (issues #943, #3717). The
 * sidebar is drawn once a contributor fills it, which can be after the screen
 * has mounted. Returning the children bare until then would give them another
 * parent once it appears: React would unmount the tabs and mount them again,
 * so each tab would send its requests twice and lose what was typed in it. The
 * wrapper is therefore always there; without a sidebar it carries no class, so
 * the screen is a single column.
 */
export function DetailSidebarLayout({ sidebar, children, className }: DetailSidebarLayoutProps): ReactNode {
  return (
    <div
      className={
        sidebar === null ? undefined : cn('grid items-start gap-x-6 lg:grid-cols-[minmax(0,1fr)_20rem]', className)
      }
    >
      {children}
      {sidebar}
    </div>
  );
}
