import type { CustomerAccountReadPort, OrganizationDetailsPort, PromotionStatsGroupBy, PromotionUsageStats } from '@endora-commerce/contracts';
import { isUuidShape } from '@endora-commerce/contracts';
import { orgConstraintFor, type OrgConstraint } from '@endora-commerce/platform/tenancy';
import type { PromotionRuleTargetPorts } from '../routes.js';

type Entry = PromotionUsageStats['breakdown'][number];
/** What an entry says beside its key. */
type Named = Pick<Entry, 'label' | 'unnamed'>;

export interface StatsNameSources {
  /** The Rule Builder's lookups, which already answer within the reader's organizations. */
  readonly targets: Pick<PromotionRuleTargetPorts, 'organizations' | 'customerGroups' | 'salesChannels'>;
  /** Tenant-scoped by its owner: an account outside the reader's organizations is not in the answer. */
  readonly customers: Pick<CustomerAccountReadPort, 'findByIds'>;
  /** Says which organizations are personal: the name of one is a customer's name. */
  readonly organizations: Pick<OrganizationDetailsPort, 'findByIds'>;
  /** Whether this administrator holds the permission to read customers. */
  readonly mayReadCustomers: (adminUserId: string) => Promise<boolean>;
}

const byId = (rows: readonly { id: string; name: string; code?: string }[] | undefined): Map<string, string> | null =>
  rows === undefined ? null : new Map(rows.map((row) => [row.id, row.name || row.code || row.id]));

/**
 * Names the entries of a breakdown (issue #4004). An entry keeps its key and its figures whatever
 * comes of its name; a lookup that is off or fails names nothing, and the reader sees the key.
 *
 * @param adminUserId who reads; `null` for a reader that is no administrator.
 * @param scope the organizations the reader reaches; the ambient tenant context by default.
 */
export async function nameStatsBreakdown(
  stats: PromotionUsageStats,
  sources: StatsNameSources,
  adminUserId: string | null,
  scope: OrgConstraint = orgConstraintFor(),
): Promise<PromotionUsageStats> {
  const ids = stats.breakdown.flatMap(({ key }) => (key !== null && isUuidShape(key) ? [key] : []));
  if (stats.groupBy === null || ids.length === 0) return stats;
  let nameOf: (id: string) => Named;
  try {
    nameOf = await lookup(stats.groupBy, ids, sources, adminUserId, scope);
  } catch (err) {
    console.warn('[promotions] the names of a usage breakdown could not be read', err);
    return stats;
  }
  return {
    ...stats,
    breakdown: stats.breakdown.map((entry) => (entry.key === null ? entry : { ...entry, ...nameOf(entry.key) })),
  };
}

async function lookup(
  groupBy: PromotionStatsGroupBy,
  ids: readonly string[],
  { targets, customers, organizations, mayReadCustomers }: StatsNameSources,
  adminUserId: string | null,
  scope: OrgConstraint,
): Promise<(id: string) => Named> {
  const readsCustomers = async (): Promise<boolean> => adminUserId !== null && (await mayReadCustomers(adminUserId));
  /** Missing from an answer that follows the reader's organizations: gone only for one who reaches all. */
  const missing: Named = { unnamed: scope.kind === 'all' ? 'deleted' : 'no_access' };
  const from =
    (names: Map<string, string> | null, absent: Named) =>
    (id: string): Named => {
      if (names === null) return {};
      const label = names.get(id);
      return label === undefined ? absent : { label };
    };
  switch (groupBy) {
    case 'organization': {
      const personal = (await readsCustomers())
        ? new Set<string>()
        : new Set((await organizations.findByIds(ids)).filter((row) => row.isPersonal).map((row) => row.id));
      const named = from(byId(await targets.organizations?.({ ids: [...ids] })), missing);
      return (id) => (personal.has(id) ? { unnamed: 'no_access' } : named(id));
    }
    case 'customerGroup':
      return from(byId(await targets.customerGroups?.()), { unnamed: 'deleted' });
    case 'salesChannel':
      return from(byId(await targets.salesChannels?.()), { unnamed: 'deleted' });
    case 'customer': {
      if (!(await readsCustomers())) return () => ({ unnamed: 'no_access' });
      const accounts = new Map((await customers.findByIds(ids)).map((account) => [account.id, account]));
      return (id) => {
        const account = accounts.get(id);
        if (account === undefined) return missing;
        if (account.deletedAt !== null || account.anonymizedAt !== null) return { unnamed: 'deleted' };
        return { label: `${account.firstName} ${account.lastName}`.trim() || account.email };
      };
    }
  }
}
