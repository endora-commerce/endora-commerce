import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type OrganizationRecord,
  type OrganizationRoleReadPort,
  type OrganizationRoleSummary,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { AuditState } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';

/**
 * What the three member Commands share — `customer_account.change_role`,
 * `customer_account.remove_member` and `customer_account.promote_organization_admin`
 * — and, for its depletion guard, `customer_account.blocked` / `.deleted`
 * (`specs/170-organization-roles/` WP-02b; `contracts/commands-audit-events.md`
 * §2–§3; research R-22, R-23, R-29, R-32).
 *
 * The persistence is a seam ({@link CustomerAccountRoleStore}) so the rules are
 * unit-tested with an in-memory store, and so this file is the one place that
 * says how the administrators are locked. Every store method runs on the
 * Command's transactional `EntityManager` (Principle XIII). The roles
 * themselves are `organizations`' — read through {@link OrganizationFacts}, on
 * that same `EntityManager` (issue #1966).
 */

/** The mutable shape of an account row these Commands write. {@link CustomerAccount} satisfies it. */
export interface CustomerAccountRoleRow {
  id: string;
  organizationId: string;
  organizationRoleId: string;
  deletedAt?: Date | null;
}

export interface CustomerAccountRoleStore {
  /**
   * The account, if it is a member of `organizationId` — a live one, unless
   * `includeRemoved` also admits a soft-deleted one; otherwise `null`.
   */
  findMember(
    organizationId: string,
    customerAccountId: string,
    options?: { includeRemoved?: boolean },
  ): Promise<CustomerAccountRoleRow | null>;
  /**
   * The ids of the Organization's **active** holders of `roleId` (neither
   * blocked nor removed), locked `for update` for the rest of the Command and
   * taken in id order, so two Commands locking one Organization's administrators
   * queue rather than deadlock (research R-29).
   */
  lockActiveHolders(organizationId: string, roleId: string): Promise<string[]>;
  save(row: CustomerAccountRoleRow): Promise<void>;
}

/**
 * The role facts a **read** outside any Command needs — a narrowing of
 * `organizationRoleReadPort`, which answers from the role cache. Never on a
 * Command's transactional path: there {@link OrganizationFacts} answers.
 */
export type OrganizationRoleLookup = Pick<OrganizationRoleReadPort, 'findRole' | 'predefinedRoleId'>;

/**
 * Issue #1966 — what this module's Commands read of an Organization and its
 * roles, on the Command's **own** `EntityManager`, through `organizations`'
 * `PersonalOrganizationProvisionApi`. Read through `organizationDetailsPort` or
 * the role cache, each read took a second pooled connection while the
 * Command's transaction held one — under pool saturation, N such Commands each
 * hold one and wait for a second — and missed what the transaction itself had
 * written (a parent Command's new Organization or conversion).
 */
export interface OrganizationFacts {
  /** The Organization, or `null` for an unknown or malformed id; `for_share` locks its row for the transaction. */
  organization(
    organizationId: string,
    lock: 'for_share' | 'none',
  ): Promise<Pick<OrganizationRecord, 'id' | 'isPersonal' | 'deletedAt' | 'mergedIntoOrganizationId'> | null>;
  /** Whether the Organization is personal, read under a share lock on its row (`for share`). */
  isPersonalLocked(organizationId: string): Promise<boolean>;
  /** Whether `customerAccountId` is the owner a personal Organization records (#2147). */
  isOwnPersonalOrganization(organizationId: string, customerAccountId: string): Promise<boolean>;
  predefinedRoleId(organizationId: string, kind: 'administrator' | 'member'): Promise<string>;
  findRole(organizationId: string, roleId: string): Promise<OrganizationRoleSummary | null>;
}

/** {@link OrganizationFacts} bound to a Command's `EntityManager`. */
export type OrganizationFactsOn = (em: EntityManager) => OrganizationFacts;

/**
 * {@link OrganizationFacts} over `organizations`' seam, each call on `em`.
 * `api` is read per call, so a lazily resolved port stays live.
 */
export function organizationFactsOver(
  api: () => Pick<
    PersonalOrganizationProvisionApi,
    'organizationWithin' | 'isOwnPersonalOrganizationWithin' | 'predefinedRoleIdWithin' | 'findRoleWithin'
  >,
): OrganizationFactsOn {
  return (em) => ({
    organization: (organizationId, lock) => api().organizationWithin(em, organizationId, lock),
    isPersonalLocked: async (organizationId) =>
      (await api().organizationWithin(em, organizationId, 'for_share'))?.isPersonal === true,
    isOwnPersonalOrganization: (organizationId, customerAccountId) =>
      api().isOwnPersonalOrganizationWithin(em, organizationId, customerAccountId),
    predefinedRoleId: (organizationId, kind) => api().predefinedRoleIdWithin(em, organizationId, kind),
    findRole: (organizationId, roleId) => api().findRoleWithin(em, organizationId, roleId),
  });
}

export interface CustomerAccountRoleCommandDeps {
  readonly organizationFacts: OrganizationFactsOn;
  readonly store: (em: EntityManager) => CustomerAccountRoleStore;
}

export function memberNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
}

/**
 * The account's role as the lookup finds it (R-32): `{ id, name, kind }`, with
 * `name` and `kind` `null` for a role the lookup no longer finds. The audit
 * state keeps the id and the kind only ({@link memberState}).
 */
export async function roleSnapshot(
  roles: Pick<OrganizationFacts, 'findRole'>,
  organizationId: string,
  roleId: string,
): Promise<{ id: string; name: string | null; kind: OrganizationRoleSummary['kind'] | null }> {
  const role = await roles.findRole(organizationId, roleId);
  return { id: roleId, name: role?.name ?? null, kind: role?.kind ?? null };
}

/**
 * A member's audit state: the account and its role by id and kind. Never the
 * role's name — a custom role's name is free text an Organization chose, and
 * the audit log carries no tenant value (D-288, issue #470).
 */
export function memberState(
  customerAccountId: string,
  role: { id: string; name?: string | null; kind: OrganizationRoleSummary['kind'] | null },
): AuditState {
  return { customerAccountId, role: { id: role.id, kind: role.kind } };
}

/**
 * The last-administrator guard, race-free (research R-29;
 * `contracts/commands-audit-events.md` §3): when `account` holds the
 * Organization's *Administrator*, lock every active holder of that role
 * **before** counting, and refuse when none would remain but `account`.
 * A second Command doing the same waits on the lock, then counts the first
 * one's committed outcome.
 */
export async function refuseLosingLastAdministrator(
  facts: Pick<OrganizationFacts, 'predefinedRoleId'>,
  store: CustomerAccountRoleStore,
  account: CustomerAccountRoleRow,
  refusal: () => HttpError,
): Promise<void> {
  const administratorRoleId = await facts.predefinedRoleId(account.organizationId, 'administrator');
  if (account.organizationRoleId !== administratorRoleId) return;
  const holders = await store.lockActiveHolders(account.organizationId, administratorRoleId);
  if (holders.filter((id) => id !== account.id).length === 0) throw refusal();
}

/**
 * The depletion guard of a block and a soft delete (`409 ORG_OWNER_DEPLETION`;
 * `specs/170-organization-roles/` WP-03, owner ruling PR-3;
 * `specs/186-aggregate-ports/` research R-17.2): `account` may not be the last
 * active, unblocked holder of a **company** Organization's *Administrator*. A
 * personal Organization's sole member is its administrator by construction, and
 * its depletion is that Organization's intended end.
 *
 * Race-free, as {@link refuseLosingLastAdministrator} is: the holders are
 * locked before they are counted. The personal check is asked only of an
 * administrator, so a member's block reads nothing of `organizations`.
 *
 * Issue #1966 — and it is asked under a share lock on the Organization's row
 * (`for share`), on this Command's transaction, before the holders are locked:
 * a concurrent conversion to a company holds that row, so the guard waits for
 * it and then counts the company's administrators, rather than exempting an
 * Organization that is personal no longer. Lock order: the account row, the
 * Organization (share), the holders.
 */
export async function refuseDepletingCompanyOrganization(
  facts: Pick<OrganizationFacts, 'predefinedRoleId' | 'isPersonalLocked'>,
  store: CustomerAccountRoleStore,
  account: CustomerAccountRoleRow,
  refusal: () => HttpError,
): Promise<void> {
  const administratorRoleId = await facts.predefinedRoleId(account.organizationId, 'administrator');
  if (account.organizationRoleId !== administratorRoleId) return;
  if (await facts.isPersonalLocked(account.organizationId)) return;
  const holders = await store.lockActiveHolders(account.organizationId, administratorRoleId);
  if (holders.filter((id) => id !== account.id).length === 0) throw refusal();
}

/** A domain-event envelope (`EventBase`). */
export function eventEnvelope(): { eventId: string; occurredAt: string } {
  return { eventId: randomUUID(), occurredAt: new Date().toISOString() };
}

/** The store over a Command's `EntityManager`. */
export function entityManagerAccountRoleStore(em: EntityManager): CustomerAccountRoleStore {
  // command-coverage-ignore: the account writes below run only inside the three
  // member Commands, on the `em` the bus handed them, and the bus records each
  // Command's one audit entry; this factory is their persistence.
  return {
    async findMember(organizationId, customerAccountId, options = {}) {
      // A malformed id names no member; PostgreSQL would answer it with a 500 (issue #781).
      if (!isUuidShape(customerAccountId)) return null;
      return em.findOne(CustomerAccount, {
        id: customerAccountId,
        organizationId,
        ...(options.includeRemoved ? {} : { deletedAt: null }),
      });
    },
    async lockActiveHolders(organizationId, roleId) {
      const rows = (await em.execute(
        `select "id" from "customer_accounts"
          where "organization_id" = ? and "organization_role_id" = ?
            and "deleted_at" is null and "blocked_at" is null
          order by "id"
          for update`,
        [organizationId, roleId],
      )) as Array<{ id: string }>;
      return rows.map((row) => row.id);
    },
    async save() {
      await em.flush();
    },
  };
}
