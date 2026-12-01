import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import { QueryOrder, raw } from '@mikro-orm/core';
import {
  MEMBERSHIP_CHANGE_SOURCES,
  type CustomerAccountAdminSearchCriteria,
  type CustomerAccountAdminSearchPort,
  type CustomerAccountAdminSearchResult,
  type CustomerAccountCommandPort,
  type CustomerAccountLifecycleWritePort,
  type CustomerAccountOrganizationMoveInput,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type CustomerAccountStandaloneCreateInput,
  type CustomerAccountWriteRequestMeta,
  type MembershipPort,
} from '@endora-commerce/contracts';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { toCustomerAccountRecords } from './customer-account-ports.js';
import type { TwoFactorEnrolmentReader } from './two-factor-enrolments.js';

export { ANONYMIZED_CUSTOMER_NAME, ANONYMIZED_PASSWORD_HASH } from '../commands/customer-account-anonymize.command.js';

/**
 * `customerAccountLifecycleWritePort` — the account lifecycle `customers` runs
 * over this module's table (feature 075, Phase C).
 *
 * **Deprecated since 0.113.0** (`specs/186-aggregate-ports/` T050, T051, issue
 * #1822). Every method delegates:
 *
 * - `createStandalone`, `block`, `unblock`, `softDelete`, `restore`,
 *   `setCustomerGroup`, `setCustomFieldValues` and `anonymize` to
 *   `customerAccountCommandPort`, whose Commands record the entries this
 *   service used to write by hand — the same actions and states, inside the
 *   write's transaction rather than after it. The actor is the ambient one, so
 *   `actorAdminUserId` is ignored, and the request metadata is the bus's, so
 *   `audit` is ignored (Principle XIII). A block and a deletion now end the
 *   account's sessions and run the depletion guard themselves;
 * - `setOrganization` and `detachToPersonalOrganization` (deprecated since
 *   0.114.0) to `membershipPort` (`specs/191-membership-join-requests/` T026,
 *   #1831): the membership Command `customer_account.organization.change`
 *   with `source: 'operator'`, which records its own entry under that action —
 *   the hand-written `customer_account.organization_assigned` /
 *   `_unassigned` entries are gone (Principle XIII, no double audit; rows
 *   written before keep their verbs, audit-state O-4);
 * - `listDueForAnonymization` and `hasDueForAnonymization` to
 *   `customerAccountReadPort`.
 */
export interface CustomerAccountLifecycleWriteDeps {
  /** The aggregate port the deprecated writes delegate to. */
  readonly commands: CustomerAccountCommandPort;
  /** The read port the moved work-list reads delegate to. */
  readonly reads: Pick<CustomerAccountReadPort, 'listDueForAnonymization' | 'hasDueForAnonymization'>;
  /** The membership port the two deprecated moves delegate to (191 T026). */
  readonly membership: Pick<MembershipPort, 'changeOrganization' | 'detachToPersonal'>;
}

export class CustomerAccountLifecycleWriteService implements CustomerAccountLifecycleWritePort {
  constructor(private readonly deps: CustomerAccountLifecycleWriteDeps) {}

  async createStandalone(input: CustomerAccountStandaloneCreateInput): Promise<CustomerAccountRecord> {
    return this.deps.commands.createStandalone(input);
  }

  async block(
    customerAccountId: string,
    input: { actorAdminUserId: string; reason?: string | null; audit?: CustomerAccountWriteRequestMeta },
  ): Promise<CustomerAccountRecord> {
    return this.deps.commands.block(customerAccountId, { reason: input.reason ?? null });
  }

  async unblock(
    customerAccountId: string,
    _input: { actorAdminUserId: string; audit?: CustomerAccountWriteRequestMeta },
  ): Promise<CustomerAccountRecord> {
    return this.deps.commands.unblock(customerAccountId);
  }

  async softDelete(customerAccountId: string, _input: { actorAdminUserId: string }): Promise<CustomerAccountRecord> {
    return this.deps.commands.softDelete(customerAccountId);
  }

  async restore(customerAccountId: string, _input: { actorAdminUserId: string }): Promise<CustomerAccountRecord> {
    return this.deps.commands.restore(customerAccountId);
  }

  /** `membershipPort.changeOrganization` with the caller's role; `actorAdminUserId` is ignored. */
  async setOrganization(
    customerAccountId: string,
    organizationId: string,
    input: CustomerAccountOrganizationMoveInput,
  ): Promise<CustomerAccountRecord> {
    const moved = await this.deps.membership.changeOrganization({
      customerAccountId,
      organizationId,
      organizationRoleId: input.organizationRoleId,
      source: MEMBERSHIP_CHANGE_SOURCES.operator,
    });
    return moved.customerAccount;
  }

  /**
   * D-178 — an operator detaching a member from a company, as
   * `membershipPort.detachToPersonal`. The Command resolves the account's own
   * personal Organization and its *Administrator* role itself, so the
   * caller's `personalOrganizationId` and `organizationRoleId` — which by
   * contract always named exactly those — are not read.
   */
  async detachToPersonalOrganization(
    customerAccountId: string,
    _personalOrganizationId: string,
    _input: CustomerAccountOrganizationMoveInput,
  ): Promise<CustomerAccountRecord> {
    const moved = await this.deps.membership.detachToPersonal({ customerAccountId, source: MEMBERSHIP_CHANGE_SOURCES.operator });
    return moved.customerAccount;
  }

  async setCustomerGroup(
    customerAccountId: string,
    customerGroupId: string | null,
    _input: { actorAdminUserId: string },
  ): Promise<CustomerAccountRecord> {
    return this.deps.commands.setCustomerGroup(customerAccountId, { customerGroupId });
  }

  async setCustomFieldValues(
    customerAccountId: string,
    merge: (current: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ): Promise<CustomerAccountRecord> {
    return this.deps.commands.setCustomFieldValues(customerAccountId, merge);
  }

  async listDueForAnonymization(cutoff: Date): Promise<CustomerAccountRecord[]> {
    return this.deps.reads.listDueForAnonymization(cutoff);
  }

  async hasDueForAnonymization(cutoff: Date): Promise<boolean> {
    return this.deps.reads.hasDueForAnonymization(cutoff);
  }

  async anonymize(customerAccountId: string): Promise<CustomerAccountRecord> {
    return this.deps.commands.anonymize(customerAccountId);
  }
}

/**
 * The admin customer list (feature 040, US5).
 *
 * `customers` built the whole query itself — the lifecycle filter, the
 * sales-rep visibility scope, the free-text predicate and the page — against
 * this module's entity. The **shape** of the answer is that module's screen and
 * the **statement** is this module's table, so the criteria cross as plain data
 * and the SQL stays here. It has to be one statement: narrowing a page after
 * the fact returns fewer rows than the caller asked for, and paging after
 * narrowing reads the whole table.
 */
export class CustomerAccountAdminSearchService implements CustomerAccountAdminSearchPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly twoFactorEnrolments: TwoFactorEnrolmentReader,
  ) {}

  async search(
    criteria: CustomerAccountAdminSearchCriteria,
  ): Promise<CustomerAccountAdminSearchResult> {
    const and: FilterQuery<CustomerAccount>[] = [];

    if (criteria.status === 'blocked') {
      and.push({ blockedAt: { $ne: null }, deletedAt: null });
    } else if (criteria.status === 'deleted') {
      and.push({ deletedAt: { $ne: null } });
    } else {
      // The default "active" view excludes deleted accounts.
      and.push({ deletedAt: null });
    }

    if (criteria.organizationId) and.push({ organizationId: criteria.organizationId });
    if (criteria.customerGroupId) and.push({ customerGroupId: criteria.customerGroupId });

    // `null` is the platform administrator's unscoped read. Anything else is a
    // sales rep's territory.
    //
    // D-178 removed an `$or` arm here that also matched `organizationId: null`.
    // Its comment said a standalone account belonged to nobody's territory and
    // the predicate put it in **everybody's**: every sales representative's
    // customer list contained every null-organisation account on the platform,
    // and the population grew on every federated sign-in. That was a live
    // cross-territory disclosure, not an optimisation, and it is gone rather
    // than left unreachable — a predicate with no population still reads as
    // policy to whoever finds it next.
    if (criteria.allowedOrganizationIds !== null) {
      and.push({ organizationId: { $in: [...criteria.allowedOrganizationIds] } });
    }

    if (criteria.excludeDeleted) and.push({ deletedAt: null, anonymizedAt: null });

    // Issue #1903 — the custom-field filters, one id sub-select built by
    // `custom_fields`' list-filter port over this table. It is intersected with
    // this statement, whose tenant filter is the reach rule, so it narrows and
    // never widens; `findAndCount` applies it to both the page and the total,
    // as the Quote Requests list's does. The raw fragment is created fresh per
    // call, never kept (threat model F-2).
    const custom = criteria.customFieldCondition;
    if (custom) and.push({ id: { $in: raw(`(${custom.sql})`, [...custom.params]) } });

    const q = criteria.q?.trim();
    // `specs/150-admin-global-search/` — a field selection makes the match
    // literal and the order relevance-first; without one, nothing changes.
    const fields = criteria.qFields === undefined ? null : new Set(criteria.qFields);
    let orderBy: unknown = { createdAt: 'desc', id: 'desc' };
    if (q && fields === null) {
      const like = `%${q}%`;
      and.push({
        $or: [
          { email: { $ilike: like } },
          { firstName: { $ilike: like } },
          { lastName: { $ilike: like } },
        ],
      });
    } else if (q && fields !== null) {
      const escaped = q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const like = `%${escaped}%`;
      const or: FilterQuery<CustomerAccount>[] = [];
      if (fields.has('email')) or.push({ email: { $ilike: like } });
      if (fields.has('name')) or.push({ firstName: { $ilike: like } }, { lastName: { $ilike: like } });
      if (or.length === 0) return { rows: [], total: 0 };
      and.push({ $or: or });
      orderBy = [
        ...(fields.has('email')
          ? [
              {
                [raw(
                  (alias) =>
                    `case when lower(${alias}.email) = lower(?) then 0 when ${alias}.email ilike ? then 1 else 2 end`,
                  [q, `${escaped}%`],
                )]: QueryOrder.ASC,
              },
            ]
          : []),
        { updatedAt: QueryOrder.DESC },
        { id: QueryOrder.ASC },
      ];
    }

    const where: FilterQuery<CustomerAccount> = and.length ? { $and: and } : {};
    const [rows, total] = await this.emFactory().findAndCount(CustomerAccount, where, {
      orderBy: orderBy as never,
      limit: criteria.pageSize,
      offset: (criteria.page - 1) * criteria.pageSize,
    });
    return { rows: await toCustomerAccountRecords(this.twoFactorEnrolments, rows), total };
  }
}
