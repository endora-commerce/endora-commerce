import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  normalizeEmailAddress,
  type CustomerAccountLookupOptions,
  type EntityExtensionReadOptions,
  type WithEntityExtensions,
  type CustomerAccountMemberWritePort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type FullyAnonymizedOrganization,
  type VerifiedCustomerAddress,
  type CustomerAuthPort,
  type CustomerPasswordStatePort,
  type CustomerPasswordVerificationPort,
  type CustomerAuthenticationOrigin,
  type CustomerAuthenticationThrottlePort,
  type CustomerAccountRoleCommandPort,
  type CustomerAccountMemberCommandPort,
  type CustomerAccountEmailVerifiedResult,
  type CustomerRolePort,
  isUuidShape,
} from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { EntityExtensionReads } from '@endora-commerce/platform/kernel';
import { lazyEntityExtensionReads, verifyPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import type { CustomerAuthService } from './customer-auth-service.js';
import { dueForHistoryRedaction, HistoryRedactionWorkProbe } from './history-redaction-work.js';
import { makeChangeCustomerAccountRoleCommand } from '../commands/customer-account-change-role.command.js';
import { makeRemoveMemberCommand } from '../commands/customer-account-remove-member.command.js';
import { prepareCustomerAccountCreate, type CustomerAccountCreateDeps } from '../commands/customer-account-create.command.js';
import { makeMarkCustomerAccountEmailVerifiedCommand } from '../commands/customer-account-profile.commands.js';
import {
  makeAttachCustomerAccountToOrganizationCommand,
  type AttachCustomerAccountToOrganizationDeps,
} from '../commands/customer-account-attach-organization.command.js';
import {
  entityManagerAccountRoleStore,
  type CustomerAccountRoleCommandDeps,
  type OrganizationFactsOn,
  type OrganizationRoleLookup,
} from '../commands/customer-account-role-rules.js';
import type { TwoFactorEnrolmentReader } from './two-factor-enrolments.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

/**
 * The published face of `customer_accounts` (feature 075, Phase P).
 *
 * Nineteen modules read this module's table today, 51 of the sites on the
 * entity class itself. What they ask for is narrow — an account by id, by ids,
 * by e-mail, by organisation, and the two counting questions the "an
 * organisation keeps at least one admin" rule is spelled with — so that is
 * what the read port is, rather than the table.
 *
 * The mapping below is the point of the exercise and not ceremony:
 * `passwordHash` does not survive it. It is read by exactly one module, and a
 * record that carried it would turn every consumer into a place a credential
 * can leak from.
 */

/**
 * The published record, with `twoFactorEnabled` taken from `mfa` rather than
 * from this module's `two_factor_confirmed_at` column.
 *
 * The second parameter is required and has no default on purpose. That column's
 * only non-null writer was the superseded TOTP path deleted on 2026-08-25, so
 * the field was a **provably constant `false`** — on the admin customer detail,
 * on both organisation member panels, and on `GET /api/v1/me/customer`, which
 * is the buyer's own account page telling them their account is unprotected. A
 * default would let the next call site reintroduce that silently; making the
 * caller answer means the compiler asks.
 */
export function toCustomerAccountRecord(
  account: CustomerAccount,
  twoFactorEnabled: boolean,
): CustomerAccountRecord {
  return {
    id: account.id,
    organizationId: account.organizationId ?? null,
    email: account.email,
    firstName: account.firstName,
    lastName: account.lastName,
    organizationRoleId: account.organizationRoleId,
    emailVerifiedAt: account.emailVerifiedAt ?? null,
    twoFactorEnabled,
    lastLoginAt: account.lastLoginAt ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    customFieldValues: account.customFieldValues ?? {},
    deletedAt: account.deletedAt ?? null,
    customerGroupId: account.customerGroupId ?? null,
    subtreeRollupEnabled: account.subtreeRollupEnabled,
    blockedAt: account.blockedAt ?? null,
    blockReason: account.blockReason ?? null,
    blockSource: account.blockSource ?? null,
    blockedByAdminUserId: account.blockedByAdminUserId ?? null,
    blockedByCustomerAccountId: account.blockedByCustomerAccountId ?? null,
    deletionRequestedByAdminUserId: account.deletionRequestedByAdminUserId ?? null,
    anonymizedAt: account.anonymizedAt ?? null,
    preferredLanguage: account.preferredLanguage ?? null,
  };
}

/**
 * One `mfa` read for a whole page of accounts, rather than one per row.
 *
 * Every caller is a list or a single row, so batching here keeps the admin
 * customer list at two queries instead of one per customer, and leaves the
 * single-row callers spelling the same thing.
 */
export async function toCustomerAccountRecords(
  twoFactorEnrolments: TwoFactorEnrolmentReader,
  accounts: readonly CustomerAccount[],
): Promise<CustomerAccountRecord[]> {
  if (accounts.length === 0) return [];
  const enrolled = await twoFactorEnrolments(accounts.map((account) => account.id));
  return accounts.map((account) => toCustomerAccountRecord(account, enrolled.has(account.id)));
}

/** The single-row spelling of {@link toCustomerAccountRecords}. */
export async function toOneCustomerAccountRecord(
  twoFactorEnrolments: TwoFactorEnrolmentReader,
  account: CustomerAccount,
): Promise<CustomerAccountRecord> {
  return (await toCustomerAccountRecords(twoFactorEnrolments, [account]))[0]!;
}

/** `{ deletedAt: null }` when the caller asked for it, nothing otherwise. */
/** The host name side-table loaders register against (`specs/187-side-table-extensions/`). */
const CUSTOMER_ACCOUNT_HOST = 'customer_accounts.CustomerAccount';

function activeFilter(options?: CustomerAccountLookupOptions): { deletedAt?: null } {
  return options?.activeOnly ? { deletedAt: null } : {};
}

/**
 * The member order both member lists answer in: the Organization's
 * *Administrator* holders first, each group by creation date — what ordering by
 * the legacy two-value role gave, before `specs/170-organization-roles/` WP-12
 * dropped it. A stable sort over rows already in creation order.
 */
function administratorsFirst(accounts: CustomerAccount[], administratorRoleId: string): CustomerAccount[] {
  const rank = (account: CustomerAccount): number => (account.organizationRoleId === administratorRoleId ? 0 : 1);
  return [...accounts].sort((a, b) => rank(a) - rank(b));
}

export class CustomerAccountReadService implements CustomerAccountReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly twoFactorEnrolments: TwoFactorEnrolmentReader,
    /**
     * `organizations`' role read port, for {@link countAdministrators} and the
     * administrators-first order of {@link listByOrganization}
     * (`specs/170-organization-roles/`): which role is the Organization's
     * *Administrator* is that module's fact. Optional so the hand-built test
     * services that never ask need not wire it; without it the list is in
     * creation order.
     */
    private readonly roles?: Pick<OrganizationRoleLookup, 'predefinedRoleId'>,
    /**
     * The kernel's `entityExtensionReads` (`specs/187-side-table-extensions/`
     * FR-058), for `include` on {@link findById}, {@link findByIds},
     * {@link searchByEmail} and {@link listAll}. Absent in a hand-built
     * service, which has no loader to offer.
     */
    private readonly extensionReads: EntityExtensionReads = lazyEntityExtensionReads(() => undefined),
  ) {}

  async findById(
    id: string,
    options?: CustomerAccountLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord> | null> {
    if (!isUuidShape(id)) return null;
    const em = this.emFactory();
    const account = await em.findOne(CustomerAccount, {
      id,
      ...activeFilter(options),
    });
    if (!account) return null;
    const [record] = await this.#attach([await toOneCustomerAccountRecord(this.twoFactorEnrolments, account)], options, em);
    return record ?? null;
  }

  async findByIds(
    ids: readonly string[],
    options?: CustomerAccountLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord>[]> {
    if (ids.length === 0) return [];
    const em = this.emFactory();
    const accounts = await em.find(CustomerAccount, {
      id: { $in: [...ids] },
      ...activeFilter(options),
    });
    return this.#attach(await toCustomerAccountRecords(this.twoFactorEnrolments, accounts), options, em);
  }

  async #attach(
    records: CustomerAccountRecord[],
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<WithEntityExtensions<CustomerAccountRecord>[]> {
    return [...(await this.extensionReads.attach(CUSTOMER_ACCOUNT_HOST, records, options, em))];
  }

  async findByEmail(
    email: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord | null> {
    // The fold is here rather than at the four callers: this is the one
    // question "is this address taken" is asked through, and a caller that
    // folded its own way (or forgot to) is what made a registered account
    // unfindable by the address its holder had typed.
    const account = await this.emFactory().findOne(CustomerAccount, {
      email: normalizeEmailAddress(email),
      ...activeFilter(options),
    });
    return account ? toOneCustomerAccountRecord(this.twoFactorEnrolments, account) : null;
  }

  async findVerifiedByEmails(emails: readonly string[]): Promise<readonly VerifiedCustomerAddress[]> {
    const folded = [...new Set(emails.map(normalizeEmailAddress))];
    if (folded.length === 0) return [];
    const accounts = await this.emFactory().find(CustomerAccount, {
      email: { $in: folded },
      emailVerifiedAt: { $ne: null },
      deletedAt: null,
      anonymizedAt: null,
    });
    return accounts.map(({ id, email, organizationId }) => ({ email, customerAccountId: id, organizationId }));
  }

  async findInOrganization(
    id: string,
    organizationId: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord | null> {
    if (!isUuidShape(id) || !isUuidShape(organizationId)) return null;
    const account = await this.emFactory().findOne(CustomerAccount, {
      id,
      organizationId,
      ...activeFilter(options),
    });
    return account ? toOneCustomerAccountRecord(this.twoFactorEnrolments, account) : null;
  }

  async listByOrganization(
    organizationId: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord[]> {
    const accounts = await this.emFactory().find(
      CustomerAccount,
      { organizationId, ...activeFilter(options) },
      { orderBy: { createdAt: 'asc' } },
    );
    const ordered = this.roles
      ? administratorsFirst(accounts, await this.roles.predefinedRoleId(organizationId, 'administrator'))
      : accounts;
    return toCustomerAccountRecords(this.twoFactorEnrolments, ordered);
  }

  async listFullyAnonymizedOrganizations(organizationIds: readonly string[]): Promise<FullyAnonymizedOrganization[]> {
    if (organizationIds.length === 0) return [];
    return this.emFactory()
      .getConnection()
      .execute<FullyAnonymizedOrganization[]>(
        `select "organization_id" as "organizationId",
                (array_agg("id" order by "created_at", "id"))[1] as "customerAccountId"
           from "customer_accounts"
          where "organization_id" in (${organizationIds.map(() => '?').join(', ')})
          group by "organization_id"
         having bool_and("anonymized_at" is not null)`,
        [...organizationIds],
      );
  }

  async countAdministrators(
    organizationId: string,
    options?: {
      excludeCustomerAccountId?: string;
      activeOnly?: boolean;
      notBlocked?: boolean;
    },
  ): Promise<number> {
    if (!this.roles) {
      throw new Error(
        'CustomerAccountReadService.countAdministrators needs organizationRoleReadPort; construct the service with it.',
      );
    }
    const administratorRoleId = await this.roles.predefinedRoleId(organizationId, 'administrator');
    return this.emFactory().count(CustomerAccount, {
      organizationId,
      organizationRoleId: administratorRoleId,
      ...(options?.activeOnly ? { deletedAt: null } : {}),
      ...(options?.notBlocked ? { blockedAt: null } : {}),
      ...(options?.excludeCustomerAccountId
        ? { id: { $ne: options.excludeCustomerAccountId } }
        : {}),
    });
  }

  async searchByEmail(
    query: string,
    limit: number,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord>[]> {
    const trimmed = query.trim();
    const em = this.emFactory();
    const accounts = await em.find(
      CustomerAccount,
      trimmed ? { email: { $ilike: `%${escapeLikePattern(trimmed)}%` } } : {},
      { orderBy: { email: 'asc' }, limit },
    );
    return this.#attach(await toCustomerAccountRecords(this.twoFactorEnrolments, accounts), options, em);
  }

  async searchIdsByName(query: string): Promise<string[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const like = `%${escapeLikePattern(trimmed)}%`;
    const accounts = await this.emFactory().find(
      CustomerAccount,
      {
        $or: [
          { email: { $ilike: like } },
          { firstName: { $ilike: like } },
          { lastName: { $ilike: like } },
        ],
      },
      { fields: ['id'] },
    );
    return accounts.map((account) => account.id);
  }

  async listAll(options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<CustomerAccountRecord>[]> {
    const em = this.emFactory();
    const accounts = await em.find(
      CustomerAccount,
      {},
      { orderBy: { email: 'asc' } },
    );
    return this.#attach(await toCustomerAccountRecords(this.twoFactorEnrolments, accounts), options, em);
  }

  /**
   * The retention sweep's work list (`specs/186-aggregate-ports/` moved it here
   * from the lifecycle port, which lost it in 0.114.0): the ids through the shared row source,
   * then the entities through the ORM, so the tenant filter still applies.
   */
  async listDueForAnonymization(cutoff: Date): Promise<CustomerAccountRecord[]> {
    const em = this.emFactory();
    const due = dueForAnonymization(cutoff);
    const rows = await em.execute<Array<{ id: string }>>(`select "id" ${due.from}`, [...due.params]);
    if (rows.length === 0) return [];
    const accounts = await em.find(CustomerAccount, { id: { $in: rows.map((row) => row.id) } });
    return toCustomerAccountRecords(this.twoFactorEnrolments, accounts);
  }

  /**
   * The sweep tick's question, asked outside any tenant scope (issue #857;
   * `docs/docs/architecture/tenant-scoping.md` § *A scheduled tick with nothing
   * to do enters no scope*). It learns one bit, through `anyRowExists`, over the
   * work list's own row source.
   */
  async hasDueForAnonymization(cutoff: Date): Promise<boolean> {
    return anyRowExists(this.emFactory(), [dueForAnonymization(cutoff)]);
  }

  /**
   * Issue #3585 — the anonymized accounts whose history redaction rules older
   * than `version` erased, at most `limit`, in id order: the ids through the
   * shared row source (`history-redaction-work.ts`), then the entities through
   * the ORM, so the tenant filter still applies.
   */
  async listDueForHistoryRedaction(version: number, limit: number): Promise<CustomerAccountRecord[]> {
    const em = this.emFactory();
    const due = dueForHistoryRedaction(version);
    const rows = await em.execute<Array<{ id: string }>>(`select "id" ${due.from} order by "id" limit ?`, [
      ...due.params,
      limit,
    ]);
    if (rows.length === 0) return [];
    const accounts = await em.find(CustomerAccount, { id: { $in: rows.map((row) => row.id) } }, { orderBy: { id: 'asc' } });
    return toCustomerAccountRecords(this.twoFactorEnrolments, accounts);
  }

  /** Whether {@link listDueForHistoryRedaction} would list anything; the probe is `history-redaction-work.ts`'s. */
  hasDueForHistoryRedaction(version: number): Promise<boolean> {
    return new HistoryRedactionWorkProbe(this.emFactory).hasDueForHistoryRedaction(version);
  }
}

/**
 * The accounts the retention sweep anonymises at `cutoff`, as a row source —
 * **the one statement of that rule** (issue #857). Soft-deleted before the
 * cutoff and not anonymised yet, **or** anonymised by an earlier scrub that left
 * residue behind (issue #843, `hasScrubResidue` in
 * `commands/customer-account-anonymize.command.ts`). The residue branch is not
 * under the cutoff: the window already elapsed once, and an operator raising
 * `customers.deletion_retention_days` afterwards must not take the account off
 * the list for good. `listDueForAnonymization` lists through it and
 * `hasDueForAnonymization` asks through it, so a condition added here is added
 * to both by the same edit and the sweep's question cannot drift from its work
 * list.
 */
function dueForAnonymization(cutoff: Date): WorkRows {
  return {
    from:
      'from "customer_accounts" where ("deleted_at" is not null and "deleted_at" < ? and "anonymized_at" is null)' +
      ` or ("anonymized_at" is not null and ("block_reason" is not null or "custom_field_values" <> '{}'::jsonb` +
      ` or "preferred_language" is not null` +
      ` or exists (select 1 from "customer_account_value_changes" v where v."customer_account_id" = "customer_accounts"."id")))`,
    params: [cutoff],
  };
}

/**
 * Issue #222 — the one credential fact that crosses this boundary, and it
 * crosses as a date rather than as anything derived from the hash.
 *
 * Separate from {@link CustomerAccountReadService} on purpose: that read port
 * is what nineteen modules resolve, and the mapping above deliberately drops
 * `passwordHash`. "Does this account have a password its holder can use" is a
 * question one module asks, so it gets a port one module resolves.
 *
 * An unknown id answers `null`, not a throw: the caller's question is about a
 * credential, and "no account" and "no password on record" want the same
 * refusal from every caller there could be.
 */
export class CustomerPasswordStateService implements CustomerPasswordStatePort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async passwordSetAt(customerAccountId: string): Promise<Date | null> {
    // A full load rather than a projection: a partially-loaded entity in the
    // identity map is a hazard for whatever flushes next in the same unit of
    // work, and only the date leaves this method either way.
    const account = await this.emFactory().findOne(CustomerAccount, { id: customerAccountId });
    return account?.passwordSetAt ?? null;
  }
}

/**
 * Step-up re-verification, for `mfa` (feature 080, T052).
 *
 * The read is this module's own row and the comparison is the platform
 * hasher's, so both halves are on this side of the seam. The composition roots
 * held them instead: each read `passwordHash` off the entity and called
 * `verifyPassword` itself, which is a credential column and a hash comparison
 * living in a file that owns neither.
 *
 * The hash never leaves this class — that is the difference between this port
 * and a `passwordHash` field on `CustomerAccountRecord`, and it is the whole
 * reason the port exists.
 */
export class CustomerPasswordVerificationService implements CustomerPasswordVerificationPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Required, as the administrator twin's is: without it a password asked for
     * on an account screen could be guessed with no limit, beside a sign-in
     * form that has one.
     */
    private readonly throttle: CustomerAuthenticationThrottlePort,
  ) {}

  async verifyPassword(
    customerAccountId: string,
    password: string,
    context?: CustomerAuthenticationOrigin,
  ): Promise<boolean> {
    const account = await this.emFactory().findOne(CustomerAccount, { id: customerAccountId });
    if (!account) return false;
    // Counted under the account's e-mail address, the key sign-in uses, so a
    // password guessed here and one guessed at sign-in share one budget. While
    // a wait runs this rejects with 429 before the password is compared.
    return this.throttle.verify(
      {
        factor: 'password',
        account: account.email,
        ...(context?.knownDevice !== undefined ? { knownDevice: context.knownDevice } : {}),
      },
      // The bare call is the imported hasher: a class method is not in scope as
      // an identifier, so it shadows nothing.
      async () => ({ ok: await verifyPassword(account.passwordHash, password), customerAccountId: account.id }),
    );
  }
}

/**
 * `customerAccountMemberWritePort` — what is left of the member lifecycle
 * `organizations` ran over accounts in its Organizations (feature 075, Phase
 * C): `attachToOrganization`, a move between Organizations, the Membership
 * concern `specs/191-membership-join-requests/` owns.
 *
 * The port's other methods, deprecated in 0.113.0, were removed in 0.114.0
 * (`specs/186-aggregate-ports/` US12): they are `customerAccountCommandPort`'s.
 */
export class CustomerAccountMemberWriteService implements CustomerAccountMemberWritePort {
  constructor(
    /** Issue #2474 — the attach is the `customer_account.attach_organization` Command. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly twoFactorEnrolments: TwoFactorEnrolmentReader,
    /**
     * Issue #2146 — `organizations`' rule on who may join a personal
     * Organization (#1407), asked on the Command's transaction; issue #2234 —
     * the target's share lock and its role, on that transaction.
     */
    private readonly personalMembership: AttachCustomerAccountToOrganizationDeps['personalMembership'],
  ) {}

  /**
   * @deprecated since 0.114.0; use {@link MembershipPort.detachToPersonal} instead —
   * `organizations`' repair arm, its one caller, binds through it
   * (`specs/191-membership-join-requests/` T026a).
   *
   * Runs the `customer_account.attach_organization` Command (issue #2474), so
   * it needs an ambient TenantContext — a request's, or a worker's
   * `withSystemScope` — like every other write through the Command Bus.
   */
  async attachToOrganization(
    customerAccountId: string,
    organizationId: string,
    organizationRoleId: string,
  ): Promise<CustomerAccountRecord> {
    if (!isUuidShape(customerAccountId)) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
    }
    // Issue #2146 — one transaction for the rule and the write, so the rule
    // reads what the write will be checked against, and the lock it takes on a
    // legacy personal Organization is held until the write commits.
    const account = await this.commandBus.run(
      makeAttachCustomerAccountToOrganizationCommand(
        { personalMembership: this.personalMembership },
        { customerAccountId, organizationId, organizationRoleId },
      ),
    );
    return toOneCustomerAccountRecord(this.twoFactorEnrolments, account);
  }
}

/**
 * `CustomerAuthService.login` resolves to a `LoginResult` carrying the
 * `CustomerAccount` entity. The port hands back the record instead — the same
 * substitution the read service makes, for the same reason.
 *
 * The service arrives as a **getter** rather than a value so the adapter reads
 * it from the container per call. Constructing a second `CustomerAuthService`
 * here is precisely the divergence this module's conversion removed: the two
 * composition roots each built one, and their MFA argument differed.
 */
export function createCustomerAuthPort(
  getService: () => CustomerAuthService,
  twoFactorEnrolments: TwoFactorEnrolmentReader,
): CustomerAuthPort {
  return {
    async login(input) {
      const outcome = await getService().login(input);
      if (outcome.status !== 'authenticated') return outcome;
      return {
        status: 'authenticated',
        customerAccount: await toOneCustomerAccountRecord(
          twoFactorEnrolments,
          outcome.customerAccount,
        ),
        sessionCookieValue: outcome.sessionCookieValue,
        sessionExpiresAt: outcome.sessionExpiresAt,
        knownDevice: outcome.knownDevice,
      };
    },
    changePassword: (customerAccountId, currentPassword, newPassword, context) =>
      getService().changePassword(customerAccountId, currentPassword, newPassword, context),
    logout: (sessionId) => getService().logout(sessionId),
    logoutByCookie: (sessionCookieValue) => getService().logoutByCookie(sessionCookieValue),
  };
}

/**
 * `specs/176-command-hooks-outbox/` — what {@link prepareCustomerAccountCreate}
 * maps a just-written account with. A brand-new account holds no second factor,
 * so the record says so without asking `mfa`: the Command runs inside its
 * caller's transaction, and a read on another connection there would be a
 * remote call holding it open for an answer that is known.
 */
const newAccountRecord = (account: CustomerAccount): CustomerAccountRecord => toCustomerAccountRecord(account, false);

/**
 * `customerAccountMemberCommandPort` — the account's writes as Command
 * factories, for `organizations` to run as children of its own Commands: the
 * creation, as a child of `organization.register` (`specs/176-command-hooks-outbox/`
 * FR-002, FR-005), whose password `prepareCreate` hashes before the caller's
 * transaction; and the e-mail verification stamp, as a child of
 * `organization.email_verified` (issue #2128) — the Command
 * `customerAccountCommandPort.markEmailVerified` runs top-level.
 * Issue #2146 — the creation Command asks `organizations`' single-owner rule of
 * a personal Organization on its own transaction (`personalMembership`).
 */
export function createCustomerAccountMemberCommandPort(
  deps: Pick<CustomerAccountCreateDeps, 'personalMembership'>,
): CustomerAccountMemberCommandPort {
  return {
    // `specs/189-command-middleware/` D-296.15 — no claim: the Command is a
    // child, which inherits a bound root's claim and needs none of its own.
    prepareCreate: (input) =>
      prepareCustomerAccountCreate(input, { toRecord: newAccountRecord, personalMembership: deps.personalMembership }),
    markEmailVerifiedCommand: (customerAccountId, { verifiedAt, expectedEmail }) =>
      makeMarkCustomerAccountEmailVerifiedCommand(
        { customerAccountId, verifiedAt, ...(expectedEmail !== undefined ? { expectedEmail } : {}) },
        // Set by now: the Command stamped it, or found the first stamp and kept it.
        (account, alreadyVerified): CustomerAccountEmailVerifiedResult => ({
          customerAccountId: account.id,
          emailVerifiedAt: account.emailVerifiedAt!,
          alreadyVerified,
        }),
      ),
  };
}

/**
 * The member-management surface `organizations` calls (`customerRolePort`),
 * over the member Commands since `specs/170-organization-roles/` WP-02b — it
 * adapted `RoleService`, which wrote and audited by hand. A role change is the
 * `customer_account.change_role` Command, through
 * {@link createCustomerAccountRoleCommandPort}.
 */
export function createCustomerRolePort(deps: {
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  /** The member list's read, outside any Command: the role cache answers it. */
  roles: Pick<OrganizationRoleLookup, 'predefinedRoleId'>;
  /** The removal Command's reads, on its own `EntityManager` (issue #1966). */
  organizationFacts: OrganizationFactsOn;
  twoFactorEnrolments: TwoFactorEnrolmentReader;
}): CustomerRolePort {
  const commandDeps: CustomerAccountRoleCommandDeps = {
    organizationFacts: deps.organizationFacts,
    store: entityManagerAccountRoleStore,
  };
  return {
    async listMembers(organizationId) {
      const members = await deps.emFactory().find(
        CustomerAccount,
        { organizationId, deletedAt: null },
        { orderBy: { createdAt: 'asc' } },
      );
      return toCustomerAccountRecords(
        deps.twoFactorEnrolments,
        administratorsFirst(members, await deps.roles.predefinedRoleId(organizationId, 'administrator')),
      );
    },
    async removeMember(organizationId, targetCustomerAccountId) {
      await deps.commandBus.run(
        makeRemoveMemberCommand(commandDeps, { organizationId, customerAccountId: targetCustomerAccountId }),
      );
    },
  };
}

/**
 * `customerAccountRoleCommandPort` — the role assignment as a Command factory,
 * for `organizations`' role deletion to run as children (research R-22).
 */
export function createCustomerAccountRoleCommandPort(deps: {
  emFactory: () => EntityManager;
  /** The role Command's reads, on the `EntityManager` it runs on — a parent's, as a child (issue #1966). */
  organizationFacts: OrganizationFactsOn;
}): CustomerAccountRoleCommandPort<EntityManager> {
  const commandDeps: CustomerAccountRoleCommandDeps = {
    organizationFacts: deps.organizationFacts,
    store: entityManagerAccountRoleStore,
  };
  return {
    changeRole: (input) => makeChangeCustomerAccountRoleCommand(commandDeps, input),
    holdersOf: (organizationId, roleId) => roleHolders(deps.emFactory(), organizationId, roleId),
    // Issue #2241 — on the caller's transaction: `organization_role.delete`
    // asks it while it holds the Organization `for update`.
    holdersOfWithin: (em, organizationId, roleId) => roleHolders(em, organizationId, roleId),
  };
}

/**
 * Every holder of a role — removed and blocked ones included: the foreign key
 * counts them all. A plain read, so the ids come back without loading the
 * entities into anybody's unit of work, and without a lock.
 */
async function roleHolders(em: EntityManager, organizationId: string, roleId: string): Promise<string[]> {
  const rows = (await em.execute(
    `select "id" from "customer_accounts"
      where "organization_id" = ? and "organization_role_id" = ?
      order by "id"`,
    [organizationId, roleId],
  )) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}
