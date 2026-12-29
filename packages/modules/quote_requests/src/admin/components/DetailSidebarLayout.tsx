import type { ReactNode } from 'react';

/**
 * The tabs alone, or the tabs and a sidebar beside them (issue #1452, UX audit
 * DS-20) — the grid of the quote request detail screen. In DOM order the
 * sidebar follows the tabs, so the main content comes first on a narrow screen.
 *
 * **One element tree with and without a sidebar** (issue #943). The sidebar is
 * drawn once a contributor fills it, which can be after the screen has mounted.
 * This used to return its children bare while there was no sidebar and wrap
 * them in the grid once one appeared — a different parent, so React unmounted
 * the tabs and mounted them again, and the Modify form inside them sent every
 * request it makes on opening a second time. The wrapper is now always there;
 * without a sidebar it carries no class, so the screen is the single column it
 * was.
 */
export function DetailSidebarLayout({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }): ReactNode {
  return (
    <div className={sidebar === null ? undefined : 'grid items-start gap-x-6 lg:grid-cols-[minmax(0,1fr)_20rem]'}>
      {children}
      {sidebar}
    </div>
  );
}
