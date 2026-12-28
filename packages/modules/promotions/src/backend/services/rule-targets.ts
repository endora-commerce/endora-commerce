import type {
  CatalogCategoryReadPort,
  CustomerGroupReadPort,
  DeliveryMethodReadPort,
  OrganizationDetailsPort,
  PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { PromotionRuleTargetPorts } from '../routes.js';

/** How many Organizations the picker lists, in name order; deleted and merged ones take no place. */
const ORGANIZATION_LIMIT = 200;

export interface RuleTargetSources {
  readonly salesChannels: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly customerGroups: Pick<CustomerGroupReadPort, 'listAll'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'searchByName'>;
  readonly categories: Pick<CatalogCategoryReadPort, 'listAll'>;
  /** `null` while `payment_methods` is off or not installed: its picker is empty then. */
  readonly paymentMethods: () => Pick<PaymentMethodReadPort, 'listActive'> | null;
  /** `null` while `delivery_methods` is off or not installed: its picker is empty then. */
  readonly deliveryMethods: () => Pick<DeliveryMethodReadPort, 'listActive'> | null;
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
  return {
    salesChannels: async () => (await sources.salesChannels.listAll()).map(named),
    customerGroups: async () =>
      (await sources.customerGroups.listAll()).map(({ id, code, name }) => ({ id, code, name })),
    organizations: async () =>
      (await sources.organizations.searchByName('', ORGANIZATION_LIMIT, { liveOnly: true })).map(({ id, name, taxId }) => ({
        id,
        name,
        taxId: taxId ?? null,
      })),
    categories: async () =>
      (await sources.categories.listAll({ liveOnly: true })).map((category) => ({
        id: category.id,
        slug: category.slug,
        name: labelOf(category.name),
        parentCategoryId: category.parentCategoryId,
      })),
    paymentMethods: async () => ((await sources.paymentMethods()?.listActive()) ?? []).map(named),
    deliveryMethods: async () => ((await sources.deliveryMethods()?.listActive()) ?? []).map(named),
  };
}
