import { isUuidShape } from '@endora-commerce/contracts';
import type {
  CatalogCategoryReadPort,
  CatalogProductReadPort,
  CustomerGroupReadPort,
  DeliveryMethodReadPort,
  OrganizationDetailsPort,
  PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { orgConstraintFor, orgScopeTest, reachesNoOrganization, type OrgConstraint } from '@endora-commerce/platform/tenancy';
import type { PromotionRuleTargetPorts } from '../routes.js';

/** How many Organizations the picker lists, in name order; deleted, merged and unreachable ones take no place. */
const ORGANIZATION_LIMIT = 200;

export interface RuleTargetSources {
  readonly salesChannels: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly customerGroups: Pick<CustomerGroupReadPort, 'listAll'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'searchByName' | 'findByIds'>;
  readonly categories: Pick<CatalogCategoryReadPort, 'listAll'>;
  readonly products: Pick<CatalogProductReadPort, 'findByIds'>;
  /** `null` while `payment_methods` is off or not installed: its picker is empty then. */
  readonly paymentMethods: () => Pick<PaymentMethodReadPort, 'listActive'> | null;
  /** `null` while `delivery_methods` is off or not installed: its picker is empty then. */
  readonly deliveryMethods: () => Pick<DeliveryMethodReadPort, 'listActive'> | null;
}

/**
 * The first `limit` Organizations of `search` that the caller reaches, in name
 * order. `Organization` is the tenant itself, so its port answers whoever asks
 * and the reach is applied here. A caller with a narrower reach has the page
 * widened until it holds `limit` of theirs or the matches run out.
 */
export async function organizationsInReach<T extends { readonly id: string }>(
  search: (limit: number) => Promise<readonly T[]>,
  limit: number,
  constraint: OrgConstraint = orgConstraintFor(),
): Promise<readonly T[]> {
  if (constraint.kind === 'all') return search(limit);
  if (reachesNoOrganization(constraint)) return [];
  const reaches = await orgScopeTest(constraint);
  for (let page = limit * 2; ; page *= 2) {
    const rows = await search(page);
    const reached = rows.filter((row) => reaches(row.id));
    if (reached.length >= limit || rows.length < page) return reached.slice(0, limit);
  }
}

/** One label of a name written per language: the first one it has. */
const labelOf = (name: Record<string, string>): string => Object.values(name)[0] ?? '';

/**
 * What the Rule Builder's pickers offer, read from the modules that own the
 * records (issue #3112).
 */
export function createRuleTargets(sources: RuleTargetSources): Required<PromotionRuleTargetPorts> {
  const named = (row: { id: string; code: string; name: Record<string, string> }) => ({
    id: row.id,
    code: row.code,
    name: labelOf(row.name),
  });
  /** The live ones among `ids` that the caller reaches; the others are absent, whatever the reason. */
  const organizationsNamed = async (ids: readonly string[]) => {
    const reaches = await orgScopeTest(orgConstraintFor());
    return (await sources.organizations.findByIds(ids.filter((id) => isUuidShape(id)))).filter(
      (row) => row.deletedAt === null && reaches(row.id),
    );
  };
  return {
    salesChannels: async () => (await sources.salesChannels.listAll()).map(named),
    customerGroups: async () =>
      (await sources.customerGroups.listAll()).map(({ id, code, name }) => ({ id, code, name })),
    organizations: async ({ search = '', ids } = {}) =>
      (ids === undefined
        ? await organizationsInReach(
            (limit) => sources.organizations.searchByName(search.trim(), limit, { liveOnly: true }),
            ORGANIZATION_LIMIT,
          )
        : await organizationsNamed(ids)
      ).map(({ id, name, taxId }) => ({ id, name, taxId: taxId ?? null })),
    categories: async () =>
      (await sources.categories.listAll({ liveOnly: true })).map((category) => ({
        id: category.id,
        slug: category.slug,
        name: labelOf(category.name),
        parentCategoryId: category.parentCategoryId,
      })),
    products: async ({ ids = [] } = {}) =>
      (await sources.products.findByIds(ids.filter((id) => isUuidShape(id))))
        .filter((product) => product.deletedAt === null)
        .map(({ id, sku, name }) => ({ id, sku, name })),
    paymentMethods: async () => ((await sources.paymentMethods()?.listActive()) ?? []).map(named),
    deliveryMethods: async () => ((await sources.deliveryMethods()?.listActive()) ?? []).map(named),
  };
}
