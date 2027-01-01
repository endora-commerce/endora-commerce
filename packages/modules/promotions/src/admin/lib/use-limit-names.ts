import { useEffect, useMemo, useState } from 'react';
import { RULE_TARGET_MAX_IDS, type Promotion } from '@endora-commerce/contracts';
import { promotionsClient } from '../api/promotions-client.js';

/** What limits a promotion beside its rule. */
export type PromotionLimits = Pick<
  Promotion,
  'organizationId' | 'customerGroupId' | 'productId' | 'categoryId' | 'criteria'
>;
export type LimitKind = 'organizations' | 'customerGroups' | 'products' | 'categories' | 'attributes';

/** The names of one kind by id: `null` until they are here, `'failed'` when they did not come. */
export type Names = ReadonlyMap<string, string> | null | 'failed';

/** The ids of each kind that the limits name. */
export function limitIds(limits: PromotionLimits): Record<LimitKind, string[]> {
  const ids: Record<LimitKind, string[]> = {
    organizations: limits.organizationId === null ? [] : [limits.organizationId],
    customerGroups: limits.customerGroupId === null ? [] : [limits.customerGroupId],
    products: limits.productId === null ? [] : [limits.productId],
    categories: limits.categoryId === null ? [] : [limits.categoryId],
    attributes: [],
  };
  for (const criterion of limits.criteria) {
    switch (criterion.type) {
      case 'attribute':
        ids.attributes.push(criterion.attributeKey);
        break;
      case 'category':
        ids.categories.push(...criterion.categoryIds);
        break;
      case 'product':
        ids.products.push(...criterion.productIds);
        break;
      case 'customerGroup':
        ids.customerGroups.push(...criterion.customerGroupIds);
        break;
      case 'organization':
        ids.organizations.push(...criterion.organizationIds);
        break;
    }
  }
  return ids;
}

async function byId<T>(ids: readonly string[], load: (ids: string[]) => Promise<T[]>): Promise<T[]> {
  const unique = [...new Set(ids)];
  const chunks = Array.from({ length: Math.ceil(unique.length / RULE_TARGET_MAX_IDS) }, (_, index) =>
    unique.slice(index * RULE_TARGET_MAX_IDS, (index + 1) * RULE_TARGET_MAX_IDS),
  );
  return (await Promise.all(chunks.map(load))).flat();
}

const named = (items: { id: string; name: string; code?: string; slug?: string; sku?: string }[]): Map<string, string> =>
  new Map(items.map((item) => [item.id, item.name || item.code || item.slug || item.sku || item.id]));

const LOADERS: Record<LimitKind, (ids: readonly string[]) => Promise<Map<string, string>>> = {
  organizations: async (ids) => named(await byId(ids, (chunk) => promotionsClient.ruleTargetOrganizations({ ids: chunk }))),
  products: async (ids) => named(await byId(ids, promotionsClient.ruleTargetProducts)),
  customerGroups: async () => named(await promotionsClient.ruleTarget('customer-groups')),
  categories: async () => named(await promotionsClient.ruleTarget('categories')),
  attributes: async () =>
    new Map((await promotionsClient.ruleAttributes()).map((attribute) => [attribute.key, attribute.labelDefault || attribute.key])),
};
const KINDS = Object.keys(LOADERS) as LimitKind[];
const NONE: Record<LimitKind, Names> = { organizations: null, customerGroups: null, products: null, categories: null, attributes: null };

/**
 * The names behind the limits of the stored promotion. An id an answer leaves out belongs to a record
 * that was deleted or that the administrator has no access to; the two are not told apart. The
 * customer groups are read for every promotion, because the picker lists them.
 */
export function useLimitNames(stored: PromotionLimits | null): {
  names: Record<LimitKind, Names>;
  failed: boolean;
  retry: () => void;
} {
  const [names, setNames] = useState(NONE);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify(stored === null ? null : limitIds(stored));
  useEffect(() => {
    let alive = true;
    setNames(NONE);
    const ids = JSON.parse(key) as Record<LimitKind, string[]> | null;
    for (const kind of KINDS) {
      const wanted = ids?.[kind] ?? [];
      if (wanted.length === 0 && kind !== 'customerGroups') continue;
      const put = (answer: Names): void => {
        if (alive) setNames((current) => ({ ...current, [kind]: answer }));
      };
      LOADERS[kind](wanted).then(put, () => put('failed'));
    }
    return () => {
      alive = false;
    };
  }, [key, attempt]);
  const failed = useMemo(() => Object.values(names).includes('failed'), [names]);
  return { names, failed, retry: () => setAttempt((n) => n + 1) };
}
