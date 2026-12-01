import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminJoinRequestView,
  CompanyJoinRequestView,
  CustomerAccountReadPort,
  OrganizationRoleReadPort,
  RegistrantJoinRequestView,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';

/**
 * The storefront and admin projections of a join request
 * (`specs/191-membership-join-requests/contracts/storefront-api.md` §2 – §3,
 * `admin-api.md` §2). A request is the target's record; the registrant lives
 * in their personal Organization, outside a company administrator's tenant
 * reach, so their names are read through one named hatch over the ids of
 * requests the caller already reached (research R-13). The placement is named
 * only when the viewer reaches it (FR-106).
 */
export const JOIN_REQUEST_REGISTRANTS_SCOPE_REASON = 'organizations: the registrants of join requests a decider reaches';

/** The registrant's own request (§2): nothing names the target or the placement. */
export function toRegistrantJoinRequestView(row: OrganizationJoinRequest): RegistrantJoinRequestView {
  return {
    id: row.id,
    state: row.state,
    requestedTaxId: row.requestedTaxId,
    requestedName: row.requestedName ?? null,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    rejectionReason: row.state === 'rejected' ? (row.rejectionReason ?? null) : null,
    version: row.version,
  };
}

export interface JoinRequestViewDeps {
  readonly emFactory: () => EntityManager;
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findByIds'>;
  readonly roles: () => Pick<OrganizationRoleReadPort, 'roleRef'>;
}

export interface JoinRequestViewOptions {
  /** The response language, for a predefined role's name. */
  readonly language: string;
  /** Whether the viewer reaches this placement (a branch; the target is always reached). */
  readonly reaches: (organizationId: string) => Promise<boolean>;
}

export class JoinRequestViews {
  constructor(private readonly deps: JoinRequestViewDeps) {}

  async company(rows: readonly OrganizationJoinRequest[], options: JoinRequestViewOptions): Promise<CompanyJoinRequestView[]> {
    const ids = [...new Set(rows.map((row) => row.customerAccountId))];
    const accounts =
      ids.length === 0
        ? []
        : await withSystemScope(JOIN_REQUEST_REGISTRANTS_SCOPE_REASON, () => this.deps.accounts().findByIds(ids));
    const byId = new Map(accounts.map((account) => [account.id, account]));
    const placementIds = [...new Set(rows.flatMap((row) => (row.state === 'approved' && row.placementOrganizationId ? [row.placementOrganizationId] : [])))];
    const placements =
      placementIds.length === 0 ? [] : await this.deps.emFactory().find(Organization, { id: { $in: placementIds } }, { fields: ['id', 'name'] });
    const names = new Map(placements.map((organization) => [organization.id, organization.name]));

    return Promise.all(
      rows.map(async (row): Promise<CompanyJoinRequestView> => {
        const account = byId.get(row.customerAccountId);
        let placement: CompanyJoinRequestView['placement'] = null;
        let grantedRole: CompanyJoinRequestView['grantedRole'] = null;
        if (row.state === 'approved' && row.placementOrganizationId) {
          const isTarget = row.placementOrganizationId === row.organizationId;
          const name = names.get(row.placementOrganizationId);
          const reached = name !== undefined && (isTarget || (await options.reaches(row.placementOrganizationId)));
          placement = { isTarget, organization: reached ? { id: row.placementOrganizationId, name } : null };
          if (reached && row.grantedOrganizationRoleId) {
            grantedRole = await this.deps.roles().roleRef(row.placementOrganizationId, row.grantedOrganizationRoleId, options.language);
          }
        }
        return {
          id: row.id,
          state: row.state,
          registrant: {
            customerAccountId: row.customerAccountId,
            firstName: account?.firstName ?? '',
            lastName: account?.lastName ?? '',
            email: account?.email ?? '',
          },
          requestedName: row.requestedName ?? null,
          note: row.note ?? null,
          createdAt: row.createdAt.toISOString(),
          submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
          expiresAt: row.expiresAt.toISOString(),
          decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
          decidedByKind: row.decidedByKind ?? null,
          placement,
          grantedRole,
          version: row.version,
        };
      }),
    );
  }

  async admin(rows: readonly OrganizationJoinRequest[], options: JoinRequestViewOptions): Promise<AdminJoinRequestView[]> {
    const company = await this.company(rows, options);
    const targetIds = [...new Set(rows.map((row) => row.organizationId))];
    const targets =
      targetIds.length === 0 ? [] : await this.deps.emFactory().find(Organization, { id: { $in: targetIds } }, { fields: ['id', 'name', 'status'] });
    const byId = new Map(targets.map((organization) => [organization.id, organization]));
    return rows.map((row, index) => {
      const target = byId.get(row.organizationId);
      return {
        ...company[index]!,
        organization: { id: row.organizationId, name: target?.name ?? '', status: target?.status ?? 'blocked' },
        routing: row.routing ?? null,
        operatorReason: row.operatorReason ?? null,
        origin: row.origin,
        salesChannelId: row.salesChannelId ?? null,
      };
    });
  }
}
