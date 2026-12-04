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
 * says how the administrators are locked — and, since issue #2211, the order
 * every membership Command takes its locks in ({@link lockSubjectAndAdministrators}). Every store method runs on the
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
   * Phase 2 of the lock order stated on {@link lockSubjectAndAdministrators}: the subject's row and,
   * when `administrators` is given, that Organization's **active** holders of
   * the role (neither blocked nor removed), in **one** statement, in id order,
   * `for update` for the rest of the Command. Answers the ids of the active
   * holders it locked — the subject among them when it is one.
   */
  lockAccounts(subjectId: string, administrators: AdministratorSet | null): Promise<string[]>;
  /**
   * Phase 3: reloads `row` from the database onto the same object (the lock
   * statement does not refresh the unit of work). `false` when it is gone.
   */
  reload(row: CustomerAccountRoleRow): Promise<boolean>;
  save(row: CustomerAccountRoleRow): Promise<void>;
}

/** An Organization's administrators, by the role that makes them so. */
export interface AdministratorSet {
  readonly organizationId: string;
  readonly roleId: string;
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
 * An Organization row a membership Command locks in Phase 1 of the lock order
 * stated on {@link lockSubjectAndAdministrators} (issue #2211).
 */
export interface OrganizationLock {
  readonly organizationId: string;
  /** Takes the row's lock, at its final strength. */
  readonly take: () => Promise<void>;
}

/** Phase 1 of the lock order ({@link lockSubjectAndAdministrators}): `locks`, in ascending Organization id, each row once. */
export async function lockOrganizations(locks: readonly OrganizationLock[]): Promise<void> {
  const key = (lock: OrganizationLock) => lock.organizationId.toLowerCase();
  if (new Set(locks.map(key)).size !== locks.length) {
    throw new Error('lockOrganizations: each Organization row is locked once, at its final strength.');
  }
  for (const lock of [...locks].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))) {
    await lock.take();
  }
}

function versionConflict(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.VERSION_CONFLICT,
    'The customer account changed while this request ran. Reload and try again.',
  );
}

/**
 * Phases 2 and 3 of the lock order stated below: locks `subject` — and the active
 * holders of `administrators`, when given — in one statement
 * ({@link CustomerAccountRoleStore.lockAccounts}), reloads it and refuses
 * `409 VERSION_CONFLICT` when its Organization or role is no longer the one it
 * was read with. Answers the **other** active administrators it locked.
 *
 * Issue #2211 — **the lock order** of `customer_accounts`' membership Commands
 * (`customer_account.organization.change` in the modes `move` and
 * `detach_to_personal`, `customer_account.blocked`, `customer_account.deleted`,
 * `customer_account.change_role`, `customer_account.remove_member`). This is
 * its one full statement; every other place points here.
 *
 *  - **Phase 0, no locks.** The subject is read unlocked — its Organization,
 *    role, removal and block — and so is a move's target.
 *  - **Phase 1, Organization rows** ({@link lockOrganizations}): every
 *    `organizations` row the Command locks explicitly, before any account row,
 *    in ascending id order, each row once and at its final strength (never
 *    `for share` and later `for update` on one row). A move: the source
 *    `for share` and the target as `assertMembershipAllowedWithin` takes it
 *    (`for update` for a legacy personal target), whichever id is lower first. A
 *    detach: the source `for share`. A block and a soft delete: the subject's
 *    Organization `for share`, only when Phase 0 read an administrator.
 *    `change_role` and `remove_member` lock no Organization.
 *  - **Phase 2, account rows, in one statement** ({@link CustomerAccountRoleStore.lockAccounts}):
 *    the subject together with — when the last-administrator guard applies —
 *    the Organization's active administrators, `order by id for update`. No
 *    explicit account lock follows it.
 *  - **Phase 3, re-validate** (here): the subject is reloaded; if its
 *    Organization or role differs from Phase 0, the
 *    Command is refused `409 VERSION_CONFLICT` — the caller acted on a state
 *    another write has since replaced. No retry: row locks are released only by
 *    rolling back, and a re-run would take Phase 1 while holding Phase 2. Every
 *    other decision (already blocked, removed, the guard's count) is taken on
 *    the reloaded, locked rows.
 *  - **Phase 4, writes.** Only implicit locks follow: the foreign keys' `for key
 *    share` on the target Organization and role at flush, and a detach's
 *    provisioning of the account's own personal Organization.
 *
 * Hence no Command here takes an explicit Organization lock while it holds an
 * account row, so none closes a cycle with another, or with `organizations`'
 * conversion to a company, which takes its row `for update` and locks no
 * account row (`convert-to-company.command.ts`). The mode `merge` takes no
 * Phase 1: it runs inside its merge, which holds the Organizations, and locks
 * its subject first.
 */
export async function lockSubjectAndAdministrators(
  store: CustomerAccountRoleStore,
  subject: CustomerAccountRoleRow,
  administrators: AdministratorSet | null,
): Promise<string[]> {
  const read = { organizationId: subject.organizationId, organizationRoleId: subject.organizationRoleId };
  const holders = await store.lockAccounts(subject.id, administrators);
  if (
    !(await store.reload(subject)) ||
    subject.organizationId !== read.organizationId ||
    subject.organizationRoleId !== read.organizationRoleId
  ) {
    throw versionConflict();
  }
  return holders.filter((id) => id !== subject.id);
}

/**
 * The member Commands' lock (`change_role`, `remove_member`; research R-29,
 * `contracts/commands-audit-events.md` §3), in the lock order of
 * {@link lockSubjectAndAdministrators} with no
 * Phase 1. With `guard`, and when `account` holds the Organization's
 * *Administrator*, its active administrators are locked with it and counted:
 * `lastAdministrator` is `true` when none would remain but `account`. A
 * second Command doing the same waits on the lock, then counts the first one's
 * committed outcome.
 */
export async function lockMember(
  facts: Pick<OrganizationFacts, 'predefinedRoleId'>,
  store: CustomerAccountRoleStore,
  account: CustomerAccountRoleRow,
  options: { readonly guard: boolean },
): Promise<{ lastAdministrator: boolean }> {
  const administratorRoleId = options.guard
    ? await facts.predefinedRoleId(account.organizationId, 'administrator')
    : null;
  const guarded = administratorRoleId !== null && account.organizationRoleId === administratorRoleId;
  const others = await lockSubjectAndAdministrators(
    store,
    account,
    guarded ? { organizationId: account.organizationId, roleId: administratorRoleId } : null,
  );
  return { lastAdministrator: guarded && others.length === 0 };
}

/**
 * The lock of a block and a soft delete, with their depletion guard (`409
 * ORG_OWNER_DEPLETION`; `specs/170-organization-roles/` WP-03, owner ruling
 * PR-3; `specs/186-aggregate-ports/` research R-17.2): `account` may not be the
 * last active, unblocked holder of a **company** Organization's
 * *Administrator*. A personal Organization's sole member is its administrator
 * by construction, and its depletion is that Organization's intended end.
 *
 * In the lock order of {@link lockSubjectAndAdministrators}: an administrator's
 * Organization is read `for share`
 * in Phase 1 (issue #1966 — a concurrent conversion to a company is waited for,
 * and its administrators then counted), so a member's block reads nothing of
 * `organizations`. `lastAdministrator` is `true` when the guard applies and no
 * other active administrator remains.
 */
export async function lockForDepletionGuard(
  facts: Pick<OrganizationFacts, 'predefinedRoleId' | 'isPersonalLocked'>,
  store: CustomerAccountRoleStore,
  account: CustomerAccountRoleRow,
): Promise<{ lastAdministrator: boolean }> {
  const administratorRoleId = await facts.predefinedRoleId(account.organizationId, 'administrator');
  const administrator = account.organizationRoleId === administratorRoleId;
  let company = false;
  if (administrator) {
    await lockOrganizations([
      {
        organizationId: account.organizationId,
        take: async () => {
          company = !(await facts.isPersonalLocked(account.organizationId));
        },
      },
    ]);
  }
  const guarded = administrator && company;
  const others = await lockSubjectAndAdministrators(
    store,
    account,
    guarded ? { organizationId: account.organizationId, roleId: administratorRoleId } : null,
  );
  return { lastAdministrator: guarded && others.length === 0 };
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
    async lockAccounts(subjectId, administrators) {
      // Phase 2 of the lock order (`lockSubjectAndAdministrators`): one
      // statement, so the subject and the administrators are taken in id order
      // together. The columns are the rows' latest versions once locked.
      const rows = (await em.execute(
        administrators === null
          ? `select "id", "organization_id", "organization_role_id", "deleted_at", "blocked_at"
               from "customer_accounts" where "id" = ?
              order by "id" for update`
          : `select "id", "organization_id", "organization_role_id", "deleted_at", "blocked_at"
               from "customer_accounts"
              where "id" = ?
                 or ("organization_id" = ? and "organization_role_id" = ?
                     and "deleted_at" is null and "blocked_at" is null)
              order by "id" for update`,
        administrators === null ? [subjectId] : [subjectId, administrators.organizationId, administrators.roleId],
      )) as Array<{
        id: string;
        organization_id: string;
        organization_role_id: string;
        deleted_at: Date | null;
        blocked_at: Date | null;
      }>;
      if (administrators === null) return [];
      return rows
        .filter(
          (row) =>
            row.organization_id === administrators.organizationId &&
            row.organization_role_id === administrators.roleId &&
            row.deleted_at == null &&
            row.blocked_at == null,
        )
        .map((row) => row.id);
    },
    async reload(row) {
      return (await em.refresh(row as CustomerAccount)) !== null;
    },
    async save() {
      await em.flush();
    },
  };
}
