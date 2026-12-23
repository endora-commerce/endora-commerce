import { useEffect, useState } from 'react';
import type { SeoEntityType } from '@endora-commerce/contracts';
import { apiClient, useAdminName } from '@endora-commerce/admin-kit/lib';

/** What the name lookups read: only the members used here. */
interface NamedProduct {
  name: string;
}
interface NamedCategory {
  id: string;
  name: Record<string, string>;
  slug: string;
}

/**
 * `specs/220-page-robots-canonical/` — the name of the page a canonical override names, read the
 * way the admin-kit pickers read it: a product by id, a category from the category list, a CMS page
 * by id (only where `cmsPages`: `cms` present and `cms.read` held). `undefined` while it loads, when
 * nothing is named, or when the page cannot be read — the host then names the page's type alone.
 */
export function usePageName(target: { entityType: SeoEntityType; entityId: string } | null, cmsPages: boolean): string | undefined {
  const adminName = useAdminName();
  const entityType = target?.entityType ?? null;
  const entityId = target?.entityId ?? null;
  const [found, setFound] = useState<{ key: string; name: string } | null>(null);
  const key = entityType !== null && entityId !== null ? `${entityType}:${entityId}` : null;

  useEffect(() => {
    if (entityType === null || entityId === null) return undefined;
    if (entityType === 'cms_page' && !cmsPages) return undefined;
    let live = true;
    const id = encodeURIComponent(entityId);
    const read: Promise<string | undefined> =
      entityType === 'product'
        ? apiClient.get<{ data: NamedProduct }>(`/api/v1/admin/catalog/products/${id}`).then((res) => res.data.name)
        : entityType === 'category'
          ? apiClient.get<{ data: NamedCategory[] }>('/api/v1/admin/catalog/categories').then((res) => {
              const category = res.data.find((c) => c.id === entityId);
              return category ? adminName(category.name, category.slug) : undefined;
            })
          : apiClient.get<{ data: NamedProduct }>(`/api/v1/admin/cms/pages/${id}`).then((res) => res.data.name);
    read
      .then((name) => {
        if (live && name) setFound({ key: `${entityType}:${entityId}`, name });
      })
      .catch(() => undefined);
    return (): void => {
      live = false;
    };
  }, [entityType, entityId, cmsPages, adminName]);

  return found !== null && found.key === key ? found.name : undefined;
}
