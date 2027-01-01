import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { z, type ZodType } from 'zod';
import {
  assignCustomerGroupRequestSchema,
  blockCustomerRequestSchema,
  ERROR_CODES,
  isUuidShape,
  patchCustomerPreferredLanguageBodySchema,
  type AggregateCommandOptions,
  type AuthSessionPort,
  type BuyerSelfServiceCallGrant,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountCommandPort,
  type CustomerAccountCreateInput,
  type CustomerAccountProfilePatch,
  type CustomerAccountRecord,
  type CustomerAccountStandaloneCreateInput,
  type CustomFieldMerge,
} from '@endora-commerce/contracts';
import { assertCallerSource, withCallerOptions, type BuyerSelfServiceGrant, type CallerOptions, type Command, type CommandBus, type ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import type { ConsentProofRetentionYears } from './consent-proof-retention.js';
import { makeAnonymizeCustomerAccountCommand } from '../commands/customer-account-anonymize.command.js';
import { makeChangeCustomerAccountRoleCommand } from '../commands/customer-account-change-role.command.js';
import { prepareCustomerAccountCreate } from '../commands/customer-account-create.command.js';
import {
  makeBlockCustomerAccountCommand,
  makeRestoreCustomerAccountCommand,
  makeSetCustomerCustomFieldValuesCommand,
  makeSetCustomerGroupCommand,
  makeSoftDeleteCustomerAccountCommand,
  makeUnblockCustomerAccountCommand,
} from '../commands/customer-account-lifecycle.commands.js';
import {
  makeMarkCustomerAccountEmailVerifiedCommand,
  makeUpdateCustomerAccountProfileCommand,
} from '../commands/customer-account-profile.commands.js';
import { makePromoteOrganizationAdminCommand } from '../commands/customer-account-promote-admin.command.js';
import { makeRecordHistoryRedactionCommand } from '../commands/customer-account-record-history-redaction.command.js';
import { makeRegisterStandaloneCommand } from '../commands/customer-account-register-standalone.command.js';
import { makeRemoveMemberCommand } from '../commands/customer-account-remove-member.command.js';
import {
  entityManagerAccountRoleStore,
  memberNotFound,
  type CustomerAccountRoleCommandDeps,
  type OrganizationFactsOn,
} from '../commands/customer-account-role-rules.js';
import { makeSetCustomerAccountPreferredLanguageCommand } from '../commands/customer-account-set-preferred-language.command.js';
import { makeSetCustomerAccountSubtreeRollupCommand } from '../commands/customer-account-set-subtree-rollup.command.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { toCustomerAccountRecord, toOneCustomerAccountRecord } from './customer-account-ports.js';
import type { TwoFactorEnrolmentReader } from './two-factor-enrolments.js';

/**
 * `customerAccountCommandPort` (`specs/186-aggregate-ports/` US3, issue #1822)
 * — the CustomerAccount aggregate's write port. The contract, the refusals and
 * the options are `CustomerAccountCommandPort` in `@endora-commerce/contracts`.
 *
 * **It checks no permission.** The caller is the gate: `customers`' and
 * `organizations`' admin routes ask `customers:manage` and the operator's
 * reach, then call this port, so an operator's click and a server-side call run
 * the same Command (FR-002). Each method validates `source` before it reads
 * anything (issue #1922), parses its input with the admin route's limits (a
 * refusal is `422 VALIDATION_FAILED`), and runs one Command factory of
 * `commands/`; the caller's `source` and `extensions` are added to it by
 * `withCallerOptions`, never by a second factory.
 *
 * The three member Commands (`change_role`, `remove_member`,
 * `promote_organization_admin`) are recorded against the Organization and take
 * its id; the port reads it off the live account first, which is also what
 * makes an unknown or removed account `404 NOT_FOUND` before anything is
 * written.
 */

export interface CustomerAccountCommandServiceDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly emFactory: () => EntityManager;
  readonly twoFactorEnrolments: TwoFactorEnrolmentReader;
  /**
   * `organizations`' facts on a Command's own `EntityManager` (issue #1966):
   * the roles, for the member Commands and the depletion guard, and whether an
   * Organization is personal — the guard's exemption, read under a share lock.
   */
  readonly organizationFacts: OrganizationFactsOn;
  /**
   * D-178 — `organizations`' co-transactional seam: the provisioning for
   * `createStandalone`, and (issue #2146) the single-owner rule of a personal
   * Organization that `customer_account.create` asks on its own transaction.
   */
  readonly personalOrganizations: Pick<PersonalOrganizationProvisionApi, 'provisionFor' | 'assertMembershipAllowedWithin'>;
  /** `auth`'s session store: a block and a deletion end the account's sessions. */
  readonly sessions: Pick<AuthSessionPort, 'destroyAllForCustomer'>;
  /** Runs `fn` once the enclosing Command has committed — `EventBus.afterScope`. */
  readonly afterCommit: (fn: () => Promise<void>) => Promise<void>;
  /**
   * `customer_account.anonymized.v1`, announced after the scrub has committed,
   * on the transition only, and awaited — a subscriber's erasure (forms' entries)
   * runs inside the sweep step (`specs/170-forms-module/` research R-17).
   * Absent, nothing is announced.
   */
  readonly announceAnonymized?: (payload: CustomerAccountAnonymizedEventV1) => Promise<void>;
  /**
   * The erasure grant of `customer_account.anonymized`
   * (`specs/189-command-middleware/` D-296.12), which this module's
   * `registerModule` received from `ctx.erasureGrant`. The scrub carries it;
   * absent, the composed bus refuses the scrub `COMMAND_ERASURE_UNBOUND`.
   */
  readonly anonymization?: ErasureGrant;
  /** Issue #3020 — encrypts the address kept with the proofs of an anonymised account's consents. */
  readonly proofAddressCodec?: (() => ConsentProofAddressCodec | null) | undefined;
  /** Issue #3938 — for how many years those proofs are kept. An account with consents is refused without it. */
  readonly proofRetentionYears?: ConsentProofRetentionYears | undefined;
  /**
   * Issue #3585 — the erasure grant of `customer_account.history_redaction_recorded`,
   * declared in the manifest's `erasureActions`. The version write carries it;
   * absent, the composed bus refuses it `COMMAND_ERASURE_UNBOUND`.
   */
  readonly historyRedaction?: ErasureGrant;
  /**
   * The buyer-self-service grants of `customer_account.create` and
   * `customer_account.register_standalone` (`specs/189-command-middleware/`
   * D-296.14), which this module's `registerModule` received from
   * `ctx.buyerSelfServiceGrant`. The Command carries one once the caller's
   * claim has passed its check below; asked for without it, the write refuses
   * rather than run without the claim.
   */
  readonly buyerSelfServiceGrants?: {
    readonly create: BuyerSelfServiceGrant;
    readonly registerStandalone: BuyerSelfServiceGrant;
  };
  /**
   * The checks of the callers' grants for the same two actions
   * (`specs/189-command-middleware/` D-296.15), from
   * `ctx.buyerSelfServiceCallCheck`. A caller's `options.buyerSelfService` must
   * pass the action's check before anything is hashed or built; without a
   * check the claim cannot be proven and is refused
   * `COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`.
   */
  readonly buyerSelfServiceCallChecks?: {
    readonly create: (claim: unknown) => void;
    readonly registerStandalone: (claim: unknown) => void;
  };
  /** The hasher; the platform's argon2 unless a test supplies one. */
  readonly hash?: (password: string) => Promise<string>;
}

/** A caller's claim that passed its check: the owner's grant, and the calling module's id. */
interface VerifiedBuyerSelfServiceClaim {
  readonly grant: BuyerSelfServiceGrant;
  readonly caller: string;
}

/** The admin bodies' limits, refused as the routes refuse them. */
const blockInputSchema = z.object({ reason: blockCustomerRequestSchema.shape.reason.unwrap().nullable().optional() });
const customerGroupInputSchema = assignCustomerGroupRequestSchema;
const rollupInputSchema = z.object({ enabled: z.boolean() });
const verifiedInputSchema = z.object({ verifiedAt: z.date() });
const roleInputSchema = z.object({ organizationRoleId: z.string().min(1) });
const languageInputSchema = z.object({ language: patchCustomerPreferredLanguageBodySchema.shape.preferredLanguage });
/** Issue #3585 — a rules version is a small positive integer: the column is a `smallint`. */
const historyRedactionInputSchema = z.object({ version: z.number().int().min(1).max(32_767) });

/** Parses a port input; a refusal is `422 VALIDATION_FAILED` with a field error per issue. */
function parseOrRefuse<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'The customer account write is invalid.',
    parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), issue: issue.message })),
  );
}

/** The caller's options as the Commands take them; `source` refused first (issue #1922). */
function callerOf(options: AggregateCommandOptions): CallerOptions {
  assertCallerSource(options);
  return { source: options.source, extensions: options.extensions };
}

/** The published record of an account, with its second factor as read before the Command. */
function recordWith(enrolled: ReadonlySet<string>): (account: CustomerAccount) => CustomerAccountRecord {
  return (account) => toCustomerAccountRecord(account, enrolled.has(account.id));
}

export class CustomerAccountCommandService implements CustomerAccountCommandPort {
  constructor(private readonly deps: CustomerAccountCommandServiceDeps) {}

  async create(
    input: CustomerAccountCreateInput,
    options: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant } = {},
  ): Promise<CustomerAccountRecord> {
    // 189 D-296.15 — the claim left the input for `options.buyerSelfService`.
    // An input that still carries it (a spread the type no longer catches) is
    // refused before anything is hashed, built or written, whatever its value.
    if ('buyerSelfService' in input) {
      throw new HttpError(
        500,
        ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND,
        "A call carried 'buyerSelfService' in the customer_account.create input; the claim is the caller grant in options.buyerSelfService.",
      );
    }
    const caller = callerOf(options);
    // 189 D-296.15 — the caller's claim is checked before anything is hashed
    // or built; it becomes this module's own grant on the Command.
    const claim = this.#claim('create', options.buyerSelfService);
    const { organizationId, organizationRoleId, ...rest } = input;
    // A brand-new account holds no second factor: the record says so without asking `mfa`.
    const prepared = await prepareCustomerAccountCreate(rest, {
      toRecord: (account) => toCustomerAccountRecord(account, false),
      // Issue #2146 — the Command asks the single-owner rule of a personal
      // Organization on its own transaction.
      personalMembership: () => this.deps.personalOrganizations,
      ...(this.deps.hash ? { hash: this.deps.hash } : {}),
      ...(claim ? { buyerSelfService: claim.grant, buyerSelfServiceCaller: claim.caller } : {}),
    });
    return this.deps.commandBus.run(withCallerOptions(prepared.command({ organizationId, organizationRoleId }), caller));
  }

  async createStandalone(
    input: CustomerAccountStandaloneCreateInput,
    options: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant } = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    // D-300.10 as amended — set by the storefront caller only, and checked here
    // before anything is hashed or built (189 D-296.15).
    const claim = this.#claim('registerStandalone', options.buyerSelfService);
    const { email, password, firstName, lastName, preferredLanguage } = input;
    // Issue #2023 — the account is the registration's child `customer_account.create`,
    // prepared (and its password hashed) before any transaction opens. It is
    // handed no grant and names no caller: it inherits the registration's
    // claim, and only the registration's entry names the caller (#2250).
    const account = await prepareCustomerAccountCreate(
      { email, password, firstName, lastName, ...(preferredLanguage === undefined ? {} : { preferredLanguage }) },
      {
        // Created inside this call: nobody has enrolled a second factor against it.
        toRecord: (row) => toCustomerAccountRecord(row, false),
        personalMembership: () => this.deps.personalOrganizations,
        ...(this.deps.hash ? { hash: this.deps.hash } : {}),
      },
    );
    return this.#run(
      makeRegisterStandaloneCommand(
        { personalOrganizations: this.deps.personalOrganizations },
        { email, firstName, lastName, ...(preferredLanguage === undefined ? {} : { preferredLanguage }), account },
        // The claim is this module's grant (189 D-296.14); the entry names
        // the caller (issue #2250).
        claim ? { buyerSelfService: claim.grant, buyerSelfServiceCaller: claim.caller } : {},
      ),
      caller,
    );
  }

  async updateProfile(
    id: string,
    patch: CustomerAccountProfilePatch,
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    // Asked **before** the Command opens its transaction, as `setCustomFieldValues`
    // does: a hook's after-state record and the response both carry it. An id
    // that is not a UUID is refused `404` by the Command; nobody is asked.
    const enrolled = isUuidShape(id) ? await this.deps.twoFactorEnrolments([id]) : new Set<string>();
    const account = await this.#run(
      makeUpdateCustomerAccountProfileCommand({ customerAccountId: id, patch, toRecord: recordWith(enrolled) }),
      caller,
    );
    return recordWith(enrolled)(account);
  }

  async block(
    id: string,
    input: { readonly reason?: string | null },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { reason } = parseOrRefuse(blockInputSchema, input ?? {});
    return this.#record(
      await this.#run(makeBlockCustomerAccountCommand(this.deps, { customerAccountId: id, reason: reason ?? null }), caller),
    );
  }

  async unblock(id: string, options: AggregateCommandOptions = {}): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    return this.#record(await this.#run(makeUnblockCustomerAccountCommand({ customerAccountId: id }), caller));
  }

  async softDelete(id: string, options: AggregateCommandOptions = {}): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    return this.#record(
      await this.#run(makeSoftDeleteCustomerAccountCommand(this.deps, { customerAccountId: id }), caller),
    );
  }

  async restore(id: string, options: AggregateCommandOptions = {}): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    return this.#record(await this.#run(makeRestoreCustomerAccountCommand({ customerAccountId: id }), caller));
  }

  async setCustomerGroup(
    id: string,
    input: { readonly customerGroupId: string | null },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { customerGroupId } = parseOrRefuse(customerGroupInputSchema, input);
    return this.#record(await this.#run(makeSetCustomerGroupCommand({ customerAccountId: id, customerGroupId }), caller));
  }

  async setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    // Asked **before** the Command opens its transaction: the answer is another
    // module's, and only shapes the response.
    const enrolled = await this.deps.twoFactorEnrolments([id]);
    const account = await this.#run(
      makeSetCustomerCustomFieldValuesCommand({ customerAccountId: id, merge, toRecord: recordWith(enrolled) }),
      caller,
    );
    return recordWith(enrolled)(account);
  }

  async setSubtreeRollup(
    id: string,
    input: { readonly enabled: boolean },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { enabled } = parseOrRefuse(rollupInputSchema, input);
    return this.#record(
      await this.#run(makeSetCustomerAccountSubtreeRollupCommand({ customerAccountId: id, enabled }), caller),
    );
  }

  async promoteToOrganizationAdmin(id: string, options: AggregateCommandOptions = {}): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const member = await this.#member(id);
    await this.#run(
      makePromoteOrganizationAdminCommand(this.#roleDeps(), {
        organizationId: member.organizationId,
        customerAccountId: member.id,
      }),
      caller,
    );
    return this.#reread(member.id);
  }

  async markEmailVerified(
    id: string,
    input: { readonly verifiedAt: Date },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { verifiedAt } = parseOrRefuse(verifiedInputSchema, input);
    return this.#record(
      await this.#run(makeMarkCustomerAccountEmailVerifiedCommand({ customerAccountId: id, verifiedAt }, (account) => account), caller),
    );
  }

  async changeRole(
    id: string,
    input: { readonly organizationRoleId: string },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { organizationRoleId } = parseOrRefuse(roleInputSchema, input);
    const member = await this.#member(id);
    await this.#run(
      makeChangeCustomerAccountRoleCommand(this.#roleDeps(), {
        organizationId: member.organizationId,
        customerAccountId: member.id,
        roleId: organizationRoleId,
      }),
      caller,
    );
    return this.#reread(member.id);
  }

  async setPreferredLanguage(
    id: string,
    input: { readonly language: string },
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { language } = parseOrRefuse(languageInputSchema, input);
    // The entry's own `source` names the write: `self_service` for the buyer's
    // own page, which reaches the Command through this method and names itself
    // so, and `null` for any other caller, whose code is the entry's
    // `callerSource` (issue #2672) and never a key of its state.
    const source = caller.source === 'self_service' ? 'self_service' : null;
    const account = await this.#run(
      makeSetCustomerAccountPreferredLanguageCommand({ customerAccountId: id, preferredLanguage: language, source }),
      caller,
    );
    // A `null` source never answers `null`: an unknown account is refused.
    return this.#record(account!);
  }

  async removeMember(id: string, options: AggregateCommandOptions = {}): Promise<void> {
    const caller = callerOf(options);
    const member = await this.#member(id);
    await this.#run(
      makeRemoveMemberCommand(this.#roleDeps(), { organizationId: member.organizationId, customerAccountId: member.id }),
      caller,
    );
  }

  async anonymize(id: string, options: AggregateCommandOptions = {}): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const { account, transitioned } = await this.#run(makeAnonymizeCustomerAccountCommand({
        customerAccountId: id,
        erasure: this.deps.anonymization,
        proofAddressCodec: this.deps.proofAddressCodec,
        proofRetentionYears: this.deps.proofRetentionYears,
      }),
      caller,
    );
    // Committed by now. Ids only — never the e-mail or a name the scrub removed.
    if (transitioned) {
      await this.deps.announceAnonymized?.({
        eventId: randomUUID(),
        occurredAt: account.anonymizedAt!.toISOString(),
        customerAccountId: account.id,
        organizationId: account.organizationId,
      });
    }
    return this.#record(account);
  }

  async recordHistoryRedaction(
    id: string,
    version: number,
    options: AggregateCommandOptions = {},
  ): Promise<CustomerAccountRecord> {
    const caller = callerOf(options);
    const input = parseOrRefuse(historyRedactionInputSchema, { version });
    return this.#record(await this.#run(makeRecordHistoryRedactionCommand({ customerAccountId: id, version: input.version, erasure: this.deps.historyRedaction }), caller));
  }

  /**
   * The owner's grant a buyer's own write carries, for a caller's claim that
   * passed its check (`specs/189-command-middleware/` D-296.15), with the
   * calling module's id the Command records as `buyerSelfServiceCaller`
   * (issue #2250); `undefined` without a claim. A claim that is not the caller
   * grant minted for the action — a bare `true` included — is refused
   * `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` here, before anything is
   * hashed, built or written.
   */
  #claim(method: 'create' | 'registerStandalone', claim: unknown): VerifiedBuyerSelfServiceClaim | undefined {
    if (claim === undefined) return undefined;
    const action = method === 'create' ? 'customer_account.create' : 'customer_account.register_standalone';
    const check = this.deps.buyerSelfServiceCallChecks?.[method];
    if (check === undefined) {
      throw new HttpError(
        500,
        ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND,
        `A call claiming '${action}' as a buyer's own write reached a port that holds no check for it, so the claim cannot be proven.`,
      );
    }
    check(claim);
    const grant = this.deps.buyerSelfServiceGrants?.[method];
    if (grant === undefined) {
      throw new Error(
        `customer_accounts: a buyer's own ${action} was asked for, and this port holds no grant for it. ` +
          'Pass the grants registerModule received from ctx.buyerSelfServiceGrant.',
      );
    }
    // The check passed, so `claim` is the very frozen grant the kernel minted
    // for the caller: its `moduleId` is the composition's, not the caller's word.
    return { grant, caller: (claim as BuyerSelfServiceCallGrant).moduleId };
  }

  #run<T>(command: Command<T>, caller: CallerOptions): Promise<T> {
    return this.deps.commandBus.run(withCallerOptions(command, caller));
  }

  #record(account: CustomerAccount): Promise<CustomerAccountRecord> {
    return toOneCustomerAccountRecord(this.deps.twoFactorEnrolments, account);
  }

  #roleDeps(): CustomerAccountRoleCommandDeps {
    return { organizationFacts: this.deps.organizationFacts, store: entityManagerAccountRoleStore };
  }

  /** The live account a member Command is about, for its Organization; `404 NOT_FOUND` otherwise. */
  async #member(id: string): Promise<CustomerAccount> {
    const account = isUuidShape(id) ? await this.deps.emFactory().findOne(CustomerAccount, { id, deletedAt: null }) : null;
    if (!account) throw memberNotFound();
    return account;
  }

  async #reread(id: string): Promise<CustomerAccountRecord> {
    const account = await this.deps.emFactory().findOneOrFail(CustomerAccount, { id }, { refresh: true });
    return this.#record(account);
  }
}
