import { useEffect, useRef, useState } from 'react';
import type { SeoDirectiveStatus, SeoEntityType } from '@endora-commerce/contracts';
import { apiClient, useAdminName } from '@endora-commerce/admin-kit/lib';

/** What the name lookups read: only the members used here. */
interface NamedPage {
  name: string;
}
interface NamedCategory {
  id: string;
  name: Record<string, string>;
  slug: string;
}

export interface PageRef {
  entityType: SeoEntityType;
  entityId: string;
}

/** A name as read: a category's per admin language, resolved when it is shown. */
type ReadName = string | NamedCategory;

const keyOf = (page: PageRef): string => `${page.entityType}:${page.entityId}`;

/**
 * `specs/220-page-robots-canonical/` — the names of the pages a canonical override leads to, read the
 * way the admin-kit pickers read them: a product by id, a category from the category list, a CMS page
 * by id (only where `cmsPages`: `cms` present and `cms.read` held). Each page is asked for once while
 * the host is mounted, and the category list once for all categories. The answer names a page, or is
 * `undefined` while it loads or when it cannot be read: the host then names the page's type alone.
 */
export function usePageNames(pages: readonly PageRef[], cmsPages: boolean): (page: PageRef) => string | undefined {
  const adminName = useAdminName();
  const [names, setNames] = useState<ReadonlyMap<string, ReadName>>(new Map());
  const reads = useRef(new Map<string, Promise<ReadName | undefined>>());
  const categories = useRef<Promise<NamedCategory[]> | null>(null);
  const wanted = [...new Set(pages.filter((page) => page.entityType !== 'cms_page' || cmsPages).map(keyOf))].sort().join(' ');

  useEffect(() => {
    if (wanted === '') return undefined;
    let live = true;
    const read = ({ entityType, entityId }: PageRef): Promise<ReadName | undefined> => {
      const id = encodeURIComponent(entityId);
      if (entityType === 'category') {
        categories.current ??= apiClient.get<{ data: NamedCategory[] }>('/api/v1/admin/catalog/categories').then((res) => res.data);
        return categories.current.then((list) => list.find((category) => category.id === entityId));
      }
      const path = entityType === 'product' ? `/api/v1/admin/catalog/products/${id}` : `/api/v1/admin/cms/pages/${id}`;
      return apiClient.get<{ data: NamedPage }>(path).then((res) => res.data.name);
    };
    for (const key of wanted.split(' ')) {
      const [entityType, entityId] = key.split(':') as [SeoEntityType, string];
      let pending = reads.current.get(key);
      if (pending === undefined) {
        pending = read({ entityType, entityId }).catch(() => undefined);
        reads.current.set(key, pending);
      }
      void pending.then((name) => {
        if (live && name) setNames((known) => (known.get(key) === name ? known : new Map(known).set(key, name)));
      });
    }
    return (): void => {
      live = false;
    };
  }, [wanted]);

  return (page) => {
    const name = names.get(keyOf(page));
    return typeof name === 'object' ? adminName(name.name, name.slug) : name;
  };
}

/** {@link usePageNames} for one page, or none. */
export function usePageName(target: PageRef | null, cmsPages: boolean): string | undefined {
  const nameOf = usePageNames(target === null ? [] : [target], cmsPages);
  return target === null ? undefined : nameOf(target);
}

/** The names of the pages a typed path leads to, for the status list (issue #2931); nothing is read for another canonical. */
export function useStatusTargetLabel(
  status: readonly SeoDirectiveStatus[],
  canonicalIsPath: boolean,
  cmsPages: boolean,
): (page: PageRef) => string | undefined {
  const targets = canonicalIsPath
    ? status.flatMap(({ canonical }) => (canonical.state === 'none' || canonical.target === null ? [] : [canonical.target]))
    : [];
  return usePageNames(targets, cmsPages);
}
