import { createContext, useContext, useEffect, useId } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Issue #2629 — a screen's own breadcrumb crumbs, appended by the admin shell to
 * the trail it derives from the route (the host crumb table or the module's nav
 * entry). The derived trail names where a screen sits; only the screen knows
 * what it shows, such as the record's name.
 */
export interface PageCrumb {
  /**
   * Already in the admin's language. Empty while the record is still loading:
   * the shell renders "…" rather than anything the URL holds, so no id shows.
   */
  readonly label: string;
  /**
   * Where the crumb leads. The last crumb is the current screen and renders as
   * plain text whatever it says here.
   */
  readonly href?: string | null;
}

/** What a screen has set, and for which path. Read by the shell only. */
export interface PageCrumbTrail {
  /** The calling component instance, so a stale cleanup never clears a newer screen's trail. */
  readonly owner: string;
  /** The path it was set on: the shell ignores a trail left over from another path. */
  readonly pathname: string;
  readonly crumbs: readonly PageCrumb[];
}

export type PageCrumbTrailSetter = (
  update: (current: PageCrumbTrail | null) => PageCrumbTrail | null,
) => void;

/**
 * Provided by the admin shell around the routed screen. A module never provides
 * it; outside a shell (a screen rendered on its own, in a test) the hook is a no-op.
 */
export const BreadcrumbTrailContext = createContext<PageCrumbTrailSetter | null>(null);

/**
 * Appends `crumbs` to the shell's breadcrumb trail while the calling screen is
 * mounted and on the current path; they are gone once the screen unmounts or
 * the path changes.
 *
 * Call it on every render, before any early return, with the label empty until
 * the record has loaded:
 *
 * ```tsx
 * useBreadcrumbTrail([{ label: organization?.name ?? '' }]);
 * ```
 *
 * A screen nested under a record gives the record a link and itself the leaf:
 *
 * ```tsx
 * useBreadcrumbTrail([
 *   { label: organization?.name ?? '', href: `/organizations/${id}` },
 *   { label: t('relations.title') },
 * ]);
 * ```
 */
export function useBreadcrumbTrail(crumbs: readonly PageCrumb[]): void {
  const set = useContext(BreadcrumbTrailContext);
  const owner = useId();
  const { pathname } = useLocation();
  // A caller hands a fresh array on every render; the effect follows its content.
  const key = JSON.stringify(crumbs.map((crumb) => [crumb.label, crumb.href ?? null]));
  useEffect(() => {
    if (set === null) return undefined;
    const parsed = JSON.parse(key) as [string, string | null][];
    set(() => ({ owner, pathname, crumbs: parsed.map(([label, href]) => ({ label, href })) }));
    return (): void => set((current) => (current?.owner === owner ? null : current));
  }, [set, owner, pathname, key]);
}
