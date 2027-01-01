/**
 * `customer_accounts` module contracts — the in-process port surface
 * (feature 075, Phase P).
 *
 * `customer_accounts` is the second-heaviest provider in the tree: 65 import
 * sites across 19 modules, 51 of them on the `CustomerAccount` entity alone.
 * That concentration is what this file answers — one record shape and one read
 * port, so nineteen modules stop each writing their own `em.findOne`.
 *
 * Plain TypeScript rather than Zod: these describe in-process calls, not API
 * boundaries. The module's HTTP shapes live in `customers.ts`, which is a
 * different module's surface over the same rows and stays where it is — with
 * one exception, the customer-group admin surface, whose Zod schemas arrived
 * here with the entity in feature 076 (D-79) because this module serves those
 * three routes itself.
 *
 * Nothing here imports from `backend/src/` (FR-034).
 */

import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import type { AggregateCommandOptions, BuyerSelfServiceCallGrant, CustomFieldMerge } from './aggregate-ports.js';
import type { CustomFieldListFilterCondition } from './custom-fields.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';

// --- the anonymisation event ---------------------------------------------------
//
// `specs/170-forms-module/` research R-17, contracts/events-and-webhook.md §3.
// `CustomerAccountCommandPort.anonymize` announces the irreversible step
// once, after its write and its audit row, so a module holding data attributed
// to the account can erase it within the same sweep step. Ids only: the account
// has just been scrubbed, and the event says which one, never what it held. Not
// offered to outbound webhooks.

export const CUSTOMER_ACCOUNT_ANONYMIZED_EVENT = 'customer_account.anonymized.v1';

export const CustomerAccountAnonymizedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    customerAccountId: z.string().uuid(),
    organizationId: z.string().uuid(),
  })
  .strict();
export type CustomerAccountAnonymizedEventV1 = z.infer<typeof CustomerAccountAnonymizedEventV1Schema>;

// --- the creation event -------------------------------------------------------

/**
 * `customer_account.create` committed: a customer account exists. Announced once
 * per account, whichever way it was created — a business registration, a join
 * request, an invitation, an operator, a customer's own registration or a first
 * federated sign-in. `organizationId` is the account's Organization, the personal
 * one for a private customer. Ids only.
 */
export const CUSTOMER_ACCOUNT_CREATED_EVENT = 'customer_account.created.v1';

export const CustomerAccountCreatedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    customerAccountId: z.string().uuid(),
    organizationId: z.string().uuid(),
  })
  .strict();
export type CustomerAccountCreatedEventV1 = z.infer<typeof CustomerAccountCreatedEventV1Schema>;

// --- the withdrawal events -----------------------------------------------------
//
// An account stops acting when it is blocked or deleted. Each write announces it
// once it has committed, and only when it changed the account, so a module
// holding something that acts as the account (an API key bound to it) can stop
// it. Ids only, the same shape as the anonymisation event. Unblocking and
// restoring announce nothing: what a module withdrew stays withdrawn.

/** `customer_account.blocked` committed and blocked the account (a staff block). */
export const CUSTOMER_ACCOUNT_BLOCKED_EVENT = 'customer_account.blocked.v1';

export const CustomerAccountBlockedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    customerAccountId: z.string().uuid(),
    organizationId: z.string().uuid(),
  })
  .strict();
export type CustomerAccountBlockedEventV1 = z.infer<typeof CustomerAccountBlockedEventV1Schema>;

/**
 * The setting that says for how many days a deleted account can be restored before it is anonymized.
 * `customer_accounts` declares it and anonymizes by it; `customers` refuses a later restore by it. The code
 * keeps the name it had while `customers` declared it, and so does an operator's stored value.
 */
export const CUSTOMER_DELETION_RETENTION_DAYS_SETTING = 'customers.deletion_retention_days';

/** Its default, for a shop where the setting is not registered yet. */
export const DEFAULT_CUSTOMER_DELETION_RETENTION_DAYS = 365;

/**
 * The instant before which a deletion is past the retention window. The anonymization and the restore both
 * ask it, so they cannot disagree about an account.
 */
export function customerDeletionCutoff(retentionDays: number, now: Date): Date {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

/**
 * The setting that says for how many years data kept after an account is anonymized stays (issue #3938). Another
 * module reads it through {@link KeptDataRetentionPort}, never by this code.
 */
export const KEPT_DATA_RETENTION_YEARS_SETTING = 'customer_accounts.kept_data_retention_years';
export const DEFAULT_KEPT_DATA_RETENTION_YEARS = 6;
/** What can be saved: whole years, both ends included. */
export const KEPT_DATA_RETENTION_YEARS_BOUNDS = { min: 1, max: 10 } as const;

/**
 * From when data kept after an anonymization may be deleted: `years` full years after the end of the calendar
 * year of `endedAt`. The year is read where the calendar is furthest ahead (UTC+14) and its end where it is
 * furthest behind (UTC−12), so nothing is deleted early in any time zone; what ended in the last 14 hours of a
 * year by UTC is therefore kept a year longer.
 */
export function keptDataDeleteAfter(endedAt: Date, years: number): Date {
  const year = new Date(endedAt.getTime() + 14 * 3_600_000).getUTCFullYear();
  return new Date(Date.UTC(year + years + 1, 0, 1, 12));
}

/**
 * Container name: `keptDataRetentionPort`. Owner: `customer_accounts`. The one period for data a module keeps
 * after a customer's account is anonymized, so that no module sets one of its own.
 */
export interface KeptDataRetentionPort {
  /**
   * Whole years, counted from the end of the calendar year in which the matter ended. **Throws** when the
   * setting cannot be read: the caller then deletes nothing, because a deletion cannot be undone.
   */
  years(): Promise<number>;
}

/** `customer_account.deleted` or `customer_account.remove_member` committed: the account is soft-deleted. */
export const CUSTOMER_ACCOUNT_DELETED_EVENT = 'customer_account.deleted.v1';

export const CustomerAccountDeletedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    customerAccountId: z.string().uuid(),
    organizationId: z.string().uuid(),
  })
  .strict();
export type CustomerAccountDeletedEventV1 = z.infer<typeof CustomerAccountDeletedEventV1Schema>;

// --- the verification event ------------------------------------------------------
//
// Who holds the address is known from then on, so a module holding data under an
// e-mail address alone can give it to the account. Ids only: a subscriber reads
// the address as it is when it acts, not as it was when the event was written.

/** `customer_account.email_verified` committed and verified the account's e-mail address. */
export const CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT = 'customer_account.email_verified.v1';

export const CustomerAccountEmailVerifiedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    customerAccountId: z.string().uuid(),
    organizationId: z.string().uuid(),
  })
  .strict();
export type CustomerAccountEmailVerifiedEventV1 = z.infer<typeof CustomerAccountEmailVerifiedEventV1Schema>;

// --- customer groups ---------------------------------------------------------
//
// Feature 076, D-79 — the segmentation bucket a customer belongs to. It used to
// live in `price-lists.ts` because `price_lists` owned the table; a price list
// refers to a group by id, which is a reference rather than ownership, and the
// one real foreign key into `customer_groups` is
// `customer_accounts.customer_group_id`.

export const customerGroupSchema = z.object({
  id: uuidSchema,
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  description: z.string().max(1000).nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type CustomerGroup = z.infer<typeof customerGroupSchema>;

/** `GET /api/v1/admin/customer-groups` — every group (issue #599). */
export const customerGroupListResponseSchema = z.object({
  data: z.array(customerGroupSchema),
});
export type CustomerGroupListResponse = z.infer<typeof customerGroupListResponseSchema>;

export const upsertCustomerGroupRequestSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  description: z.string().max(1000).nullable().optional(),
});

/** A segmentation bucket as a module outside `customer_accounts` sees it. */
export interface CustomerGroupRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Container name: `customerGroupReadPort`. Owner: `customer_accounts`.
 *
 * The container name is unchanged by the relocation (D-81): it is what
 * `check-port-dependencies.ts` compares, and keeping it means `pwa` did not
 * have to be edited at all. `price_lists` reads it for the pricing rule-target
 * picker and the rule-target validation; `pwa` for the push audience builder;
 * `customers` for the group name on the admin customer list.
 *
 * This module is non-deactivatable, so the gate the port registration applies
 * cannot be reached — as it could not under the previous owner, which is also
 * non-deactivatable. The registration is a `providePort` anyway, for the reason
 * its siblings give.
 */
export interface CustomerGroupReadPort {
  findById(id: string): Promise<CustomerGroupRecord | null>;
  findByIds(ids: readonly string[]): Promise<CustomerGroupRecord[]>;
  /** Every group, ordered by code. */
  listAll(): Promise<CustomerGroupRecord[]>;
}

// --- change history ----------------------------------------------------------

/** The values of a customer account a history shows: only what one write changed. */
export interface CustomerAccountValueState {
  readonly firstName?: unknown;
  readonly lastName?: unknown;
  readonly customFieldValues?: Readonly<Record<string, unknown>>;
}

/** Both sides of one stored change; the same keys on each. */
export interface CustomerAccountValueChangeRecord {
  readonly id: string;
  readonly before: CustomerAccountValueState;
  readonly after: CustomerAccountValueState;
}

/**
 * Container name: `customerAccountValueChangeReadPort`. Owner: `customer_accounts` (issue #3627).
 *
 * The values an account's audit entries only name, for the change history on the customer page.
 * **For a caller that has proved the account is in the reader's reach**: the port reads without a
 * tenant scope. A row that belongs to another account is not returned.
 */
export interface CustomerAccountValueChangeReadPort {
  /**
   * `ids` are the `valueChangeId`s of the account's own audit entries. `sinceLastMoveOnly` leaves
   * out the values from before the account last changed its Organization: pass `true` for a reader
   * whose reach is limited, who may not have seen the account where it was then.
   */
  findForAccount(
    customerAccountId: string,
    ids: readonly string[],
    options: { readonly sinceLastMoveOnly: boolean },
  ): Promise<readonly CustomerAccountValueChangeRecord[]>;
}

// --- records -----------------------------------------------------------------

export type CustomerAccountBlockSource = 'staff' | 'org_owner';

/**
 * The codes a redacted `customer_account` audit row keeps (issue #844).
 *
 * Owner: `customer_accounts`; **codes only**. When an anonymised subject's
 * audit history is erased, the platform's rule keeps ids, timestamps, booleans
 * and a few global code keys, and erases every other value. These are the keys
 * this module's audit snapshots record a *code* under that the rule would not
 * otherwise keep — `blockSource` (`staff` / `org_owner`) and `via` (how a
 * password was changed: `reset_token` / `self_service`), and two numbers
 * (issue #3585): `communicationConsentCount`, how many consents the scrub
 * deleted, and `historyRedactionVersion`, the redaction rules version. Both are
 * recorded after the history is redacted, so only a later re-redaction of an
 * account reads them. A value under one of them is still erased unless it has
 * a code's shape. Adding a key here keeps it in every erased history, so add a
 * key only when its values are codes.
 */
export const CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS: readonly string[] = [
  'blockSource',
  'via',
  'communicationConsentCount',
  'consentProofAddress',
  'historyRedactionVersion',
];

/**
 * A customer account as it crosses a module boundary — a plain shape, never
 * the ORM entity (FR-011).
 *
 * `passwordHash` is deliberately absent. It is read by exactly one module —
 * the owner — and has no business travelling: a record that carries it turns
 * every consumer into a place a credential can leak from.
 */
export interface CustomerAccountRecord {
  id: string;
  /**
   * The tenant that scopes this account. Never `null` since D-178:
   * `customer_accounts.organization_id` is `NOT NULL`, an individual is backed
   * by a single-member personal organisation, and there is no
   * "no-organization" scoping path (Principle XI).
   */
  organizationId: string;
  email: string;
  firstName: string;
  lastName: string;
  /**
   * The organization role the account holds — a role of {@link organizationId}
   * (`specs/170-organization-roles/` data-model §2; a composite foreign key in
   * the database). Never `null`: every account holds exactly one.
   */
  organizationRoleId: string;
  emailVerifiedAt: Date | null;
  /** Whether a confirmed TOTP enrolment exists. The secret itself never travels. */
  twoFactorEnabled: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  customFieldValues: Record<string, unknown>;
  deletedAt: Date | null;
  customerGroupId: string | null;
  subtreeRollupEnabled: boolean;
  blockedAt: Date | null;
  blockReason: string | null;
  blockSource: CustomerAccountBlockSource | null;
  blockedByAdminUserId: string | null;
  blockedByCustomerAccountId: string | null;
  deletionRequestedByAdminUserId: string | null;
  anonymizedAt: Date | null;
  /**
   * Issue #652 (D-292) — the language the account's owner reads: one BCP-47
   * content-language tag, spelled as the sales channel that captured it spells
   * it (`pl-PL`, `en-US`). Captured at account creation and, while still
   * `null`, at sign-in, from the request's channel and its `Accept-Language`;
   * overwritten only by the owner's own choice on the storefront account page.
   *
   * A message composed outside a request resolves it against the channel it
   * is rendered for — `scopeLanguageOf(renderChannel, preferredLanguage)`:
   * the exact language, else one of the same base language, else that
   * channel's default — so a value the channel no longer offers falls back
   * rather than failing. Inside a request the `Accept-Language` header still
   * decides the response language (D-131).
   *
   * `null` means unknown: the account predates the field and has not signed in
   * since, or was created by an operator. Personal data (D-288 list 2): never
   * written into an audit state, cleared by the anonymisation sweep.
   */
  preferredLanguage: string | null;
}

/**
 * Which accounts a lookup should consider. Soft-deleted accounts still resolve
 * from historical Orders, Invoices and RFQs, so "include them" is a real and
 * frequently correct answer — sixteen of the measured call sites pass
 * `deletedAt: null` and the rest deliberately do not.
 */
export interface CustomerAccountLookupOptions {
  /** Exclude soft-deleted accounts. Defaults to `false` — the wider read. */
  activeOnly?: boolean;
}

// --- ports -------------------------------------------------------------------

/** An e-mail address, folded, and the live account that has verified it ({@link CustomerAccountReadPort.findVerifiedByEmails}). */
export interface VerifiedCustomerAddress {
  readonly email: string;
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/** Issue #3914 — an Organization whose accounts are all anonymised, and one of them. */
export interface FullyAnonymizedOrganization {
  organizationId: string;
  /** The oldest of its accounts. */
  customerAccountId: string;
}

/**
 * Container name: `customerAccountReadPort`. Owner: `customer_accounts`.
 *
 * The union of what the nineteen consuming modules measurably ask for, and no
 * more: identity lookups by id, ids, email and organisation, plus the two
 * counting questions the org-admin invariant is enforced with.
 *
 * When `customer_accounts` is off every method throws `ModuleDisabledError`
 * (503 `MODULE_DISABLED`) at the resolution seam. That is the right answer for
 * a read whose absence would otherwise be indistinguishable from "no such
 * account": a cart approval that cannot identify its buyer must refuse, not
 * proceed anonymously.
 *
 * Whether `customer_accounts` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CustomerAccountReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`; absent or
   * empty, the answer is exactly what it was without it. The same holds for
   * {@link findByIds}, {@link searchByEmail} and {@link listAll}.
   */
  findById(
    id: string,
    options?: CustomerAccountLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord> | null>;

  findByIds(
    ids: readonly string[],
    options?: CustomerAccountLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord>[]>;

  findByEmail(
    email: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord | null>;

  /**
   * The accounts that hold one of these addresses **and have verified it**:
   * the answer to "whose address is this". A deleted or anonymised account
   * holds none. An address nobody has verified is absent from the answer; the
   * addresses are compared folded, and `email` is the folded one.
   */
  findVerifiedByEmails(emails: readonly string[]): Promise<readonly VerifiedCustomerAddress[]>;

  /**
   * The account, but only if it belongs to that organisation. The two-argument
   * form exists because every admin path that touches a member checks
   * membership first, and doing it in one query is what stops the check being
   * forgotten.
   */
  findInOrganization(
    id: string,
    organizationId: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord | null>;

  /** Members of an organisation: its *Administrator* holders first, then by creation date. */
  listByOrganization(
    organizationId: string,
    options?: CustomerAccountLookupOptions,
  ): Promise<CustomerAccountRecord[]>;

  /**
   * Issue #3914 — of these Organizations, the ones that have an account and whose accounts are all
   * anonymised, in one read. A deleted account that is not anonymised can still be restored, so its
   * Organization is not among them.
   */
  listFullyAnonymizedOrganizations(organizationIds: readonly string[]): Promise<FullyAnonymizedOrganization[]>;

  /**
   * How many accounts of the organisation hold its *Administrator* role — the
   * predicate the "an organisation keeps at least one administrator" rule is
   * spelled with since `specs/170-organization-roles/`
   * (`contracts/commands-audit-events.md` §3): optionally ignoring one id, and
   * optionally counting only active or only unblocked accounts.
   *
   * A count, not a guard: it takes no lock. The member Commands that must not
   * race (`customer_account.change_role`, `customer_account.remove_member`)
   * lock the holders themselves before counting.
   */
  countAdministrators(
    organizationId: string,
    options?: {
      excludeCustomerAccountId?: string;
      activeOnly?: boolean;
      notBlocked?: boolean;
    },
  ): Promise<number>;

  /**
   * Substring search over the e-mail address, ordered by e-mail, capped at
   * `limit`. An empty `query` returns the first `limit` accounts.
   *
   * Published after Phase P because `pwa`'s push Rule Builder is the one
   * measured consumer that asks this question, and `listAll` is not the same
   * answer: a picker that loads every account to keep 200 of them is a
   * full-table read wearing a port.
   */
  searchByEmail(
    query: string,
    limit: number,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CustomerAccountRecord>[]>;

  /**
   * Ids of accounts whose e-mail, first name or last name contains `query`,
   * case-insensitively. An empty `query` returns no ids.
   *
   * Published after Phase P, as the twin of
   * `OrganizationDetailsPort.searchIdsByName` and for the same consumer: the
   * admin orders list resolves the people a search term names, then constrains
   * orders to them. It is deliberately **not** {@link searchByEmail}, which
   * matches the address alone — an operator typing a surname into the orders
   * search expects the surname to match, and it does today.
   *
   * Ids only, and uncapped, because the caller feeds them straight into an
   * `$in` over its own table and a cap would silently drop orders rather than
   * accounts.
   */
  searchIdsByName(query: string): Promise<string[]>;

  /** Every account, for the bulk export adapter. Ordered by email. */
  listAll(options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<CustomerAccountRecord>[]>;

  /**
   * Soft-deleted accounts whose retention window elapsed before `cutoff` and
   * that have not been anonymised yet — the retention sweep's work list. It
   * also lists, whatever the cutoff, an anonymised account that an earlier
   * scrub left a block reason (before issue #843), custom field values (before
   * #802) or a preferred language (before #652) on, until
   * {@link CustomerAccountCommandPort.anonymize} has finished it.
   *
   * Moved here from `CustomerAccountLifecycleWritePort` with
   * `specs/186-aggregate-ports/` (issue #1822): a read belongs on the read port.
   */
  listDueForAnonymization(cutoff: Date): Promise<CustomerAccountRecord[]>;

  /**
   * Whether {@link listDueForAnonymization} at `cutoff` would list anything —
   * **yes or no, and nothing else** (issue #857).
   *
   * The sweep's scheduled tick asks this with no tenant context, before it
   * enters the system scope, so that a tick with no account due writes no
   * `tenant.escape_hatch` audit row. It is the work list's own predicate, so
   * `false` means the sweep would anonymise nobody. No id, row or count of any
   * account leaves it.
   */
  hasDueForAnonymization(cutoff: Date): Promise<boolean>;

  /**
   * Issue #3585 — the anonymized accounts whose audit history was last
   * redacted by rules older than `version`, or never under a version (every
   * account anonymized before versioning): the retention sweep's re-redaction
   * work list. At most `limit`, in id order. The version is the cursor: once
   * {@link CustomerAccountCommandPort.recordHistoryRedaction} has written it,
   * the account is no longer listed, so the next batch starts after it.
   */
  listDueForHistoryRedaction(version: number, limit: number): Promise<CustomerAccountRecord[]>;

  /**
   * Whether {@link listDueForHistoryRedaction} at `version` would list
   * anything — **yes or no, and nothing else**, asked by the sweep's tick with
   * no tenant context, beside {@link hasDueForAnonymization}.
   */
  hasDueForHistoryRedaction(version: number): Promise<boolean>;
}

/**
 * A new account, as the module that owns the membership asks for one.
 *
 * The **plain** password crosses, not a hash: `passwordHash` is deliberately
 * absent from {@link CustomerAccountRecord} for the same reason, and a caller
 * that hashes is a caller that has to be told which algorithm the owner uses
 * and be trusted to keep using it. Hashing belongs on the owner's side of the
 * port, and moving it there removed the last three `hashPassword` imports from
 * `organizations`.
 *
 * It carries no buyer-self-service claim: until 0.114.0 a `buyerSelfService:
 * true` here said the create was the invitee's own. The claim is the caller's
 * grant in {@link CustomerAccountCommandPort.create}'s options now
 * (`specs/189-command-middleware/` D-296.15, a sanctioned break), and
 * `prepareCreate`, whose input derives from this type, takes none: its Command
 * is a child that inherits its parent's claim.
 */
export interface CustomerAccountCreateInput {
  organizationId: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  /**
   * The organization role the account will hold, a role of
   * {@link organizationId}. Required: no production path relies on the
   * database's default (research R-28).
   */
  organizationRoleId: string;
  /**
   * Whether the address is already confirmed. Accepting an invitation implies
   * it — the invitation was delivered to that address; self-registration and
   * the admin direct-create do not.
   */
  emailVerified?: boolean;
  /**
   * Feature 175 — the account's custom-field values, ALREADY VALIDATED by the
   * caller through custom_fields' value port (the caller owns the surface and
   * must validate before its first write). Stored as given; `{}` when absent.
   */
  customFieldValues?: Record<string, unknown>;
  /**
   * Issue #652 (D-292) — the language captured from the creating request:
   * `requestScopeLanguage(requestChannel, Accept-Language)`, so a
   * tag the channel spells. Absent or `null` stores `null` — the admin
   * direct-create, which has no buyer request to read it from.
   */
  preferredLanguage?: string | null;
}

/** Absent fields are left unchanged. */
export interface CustomerAccountProfilePatch {
  /**
   * Lower-cased by the owner. Changing it clears `emailVerifiedAt`: the new
   * address has not been confirmed, and leaving the old confirmation standing
   * would let an admin verify an address by editing it.
   */
  email?: string;
  firstName?: string;
  lastName?: string;
}

/** Where a preferred-language write comes from (issue #652, D-292). */
export type CustomerPreferredLanguageSource = 'self_service' | 'sign_in';

/**
 * Container name: `customerAccountPreferencePort`. Owner: `customer_accounts`.
 *
 * Issue #652 (D-292) — the account's preferred language, the customer twin of
 * `AdminUserPreferencePort`. Two methods, because there are two writers:
 *
 * - `setPreferredLanguage` — the owner's explicit choice on the storefront
 *   account page (`customers`' `PATCH /api/v1/me/customer/preferred-language`),
 *   the only write that overwrites a stored value. The caller has already
 *   checked the tag against the request channel's languages and passes it in
 *   that channel's spelling; this port stores it as given. Throws HTTP 404
 *   `NOT_FOUND` for an id no live account has.
 * - `captureIfUnset` — a sign-in's capture (federated sign-in through `mfa`):
 *   writes only while the account has no value, and does nothing at all —
 *   no write, no audit entry — when it already has one or the id is unknown.
 *
 * Both run `customer_account.set_preferred_language` on the Command Bus. Its
 * audit entry names the field and the source and never the tag (D-288 list 2):
 * `{ changedFields: ['preferredLanguage'], source }`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. Whether
 * `customer_accounts` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CustomerAccountPreferencePort {
  setPreferredLanguage(customerAccountId: string, preferredLanguage: string): Promise<CustomerAccountRecord>;
  captureIfUnset(customerAccountId: string, preferredLanguage: string): Promise<void>;
}

/** The account a Google or Microsoft sign-in ends in, as `customer_accounts` answers it to `mfa`. */
export interface CustomerSocialLoginAccount {
  readonly id: string;
  /** `null` for an account without an organization. */
  readonly organizationId: string | null;
}

/**
 * Container name: `customerSocialLoginPort`. Owner: `customer_accounts`.
 *
 * What `mfa`'s federated sign-in asks about customer accounts (T143a). A blocked account is answered, not
 * filtered: it is still the account the address belongs to, so the caller refuses the sign-in instead of
 * creating a second one.
 *
 * `autoCreate` answers `null` when the channel does not allow registration without an organization
 * (`customers.allow_registration_without_organization`), and when no channel is named.
 */
export interface CustomerSocialLoginPort {
  resolveByEmail(email: string): Promise<(CustomerSocialLoginAccount & { readonly blocked: boolean }) | null>;
  resolveById(id: string): Promise<(CustomerSocialLoginAccount & { readonly blocked: boolean }) | null>;
  autoCreate(
    email: string,
    context: { salesChannelId: string | null; preferredLanguage?: string | null },
  ): Promise<CustomerSocialLoginAccount | null>;
}

/**
 * Container name: `customerAccountMemberWritePort`. Owner: `customer_accounts`.
 *
 * What is left of the member lifecycle `organizations` ran over accounts in
 * its organisations (feature 075, Phase C): the move of an account into the
 * Organization just provisioned for it. It is a Membership concern, which
 * `specs/191-membership-join-requests/` moves to `membershipPort`.
 *
 * The other member writes this port carried — `create`, `updateProfile`,
 * `setSubtreeRollup`, `promoteToOrganizationAdmin`, `markEmailVerified` —
 * were deprecated in 0.113.0 and removed in 0.114.0
 * (`specs/186-aggregate-ports/` US12); they are
 * {@link CustomerAccountCommandPort}'s. A role change is
 * {@link CustomerAccountRoleCommandPort}'s.
 *
 * **The method is one unit of work on this module's table only** (D-78 rule
 * 1) and audits its own write. No `EntityManager` crosses.
 *
 * When `customer_accounts` is off the method fails closed. The module is
 * non-deactivatable, so that gate cannot be reached today; it is registered
 * through `providePort` anyway, for the reason its siblings give.
 */
export interface CustomerAccountMemberWritePort {
  /**
   * Feature 051 — binds an org-less account to the organisation just
   * provisioned for it. Throws HTTP 404 `NOT_FOUND` when no account has that
   * id.
   *
   * `organizationRoleId` is a role **of `organizationId`**, written in the same
   * statement: the composite foreign key refuses the previous Organization's
   * role (`specs/170-organization-roles/` data-model §2, research R-34).
   *
   * A personal `organizationId` takes only its own customer: binding any other
   * account into it is refused `422 ORGANIZATION_PERSONAL`, token
   * `assign_member`, with `details.organizationId` and `organizationName`,
   * before anything is written, on the write's own transaction (issue #2146).
   * A role the Organization no longer has — deleted while the write waited on
   * the Organization — is refused `404 NOT_FOUND` (issue #2234).
   *
   * Its replacement provisions and binds in one recorded Command
   * (`specs/191-membership-join-requests/` `contracts/membership-port.md` §5).
   *
   * @deprecated since 0.114.0; use {@link MembershipPort.detachToPersonal} instead.
   */
  attachToOrganization(
    customerAccountId: string,
    organizationId: string,
    organizationRoleId: string,
  ): Promise<CustomerAccountRecord>;
}

// --- the authenticated-surface ports -----------------------------------------

/** What a caller sets the session cookie from after a successful first factor. */
export interface CustomerLoginResult {
  customerAccount: CustomerAccountRecord;
  /** Value to put into the Set-Cookie header. */
  sessionCookieValue: string;
  sessionExpiresAt: Date;
  /**
   * The value to set as `CUSTOMER_KNOWN_DEVICE_COOKIE_NAME`, signed and
   * `httpOnly`, beside the session. `null` or absent sets nothing.
   */
  knownDevice?: string | null;
}

/** Discriminated outcome of the first login step (feature 042). */
export type CustomerLoginOutcome =
  | ({ status: 'authenticated' } & CustomerLoginResult)
  | { status: 'mfaRequired'; challengeId: string }
  | { status: 'mfaSetupRequired'; setupTicket: string };

export interface CustomerLoginInput extends CustomerAuthenticationOrigin {
  email: string;
  password: string;
  ip?: string;
  userAgent?: string;
  salesChannelId?: string | null;
  /**
   * Issue #652 (D-292) — the sign-in request's language, already resolved
   * against its channel (`scopeLanguageOf`). Stored on the account only while
   * the account has none, and only once the password, the block and the
   * channel access have been accepted; a refused sign-in stores nothing.
   * Absent or `null` stores nothing.
   */
  language?: string | null;
}

/** Where a customer's attempt came from, as far as the caller knows. */
export interface CustomerAuthenticationOrigin {
  /**
   * The **verified** value of the `CUSTOMER_KNOWN_DEVICE_COOKIE_NAME` cookie —
   * what `request.unsignCookie(...)` returned as valid — or absent. Never the
   * raw cookie. An attempt from a device the account has completed a sign-in
   * on is counted against that device's own budget and is not refused by the
   * account-wide one.
   */
  readonly knownDevice?: string;
}

/**
 * Which customer credential an attempt presents — or, for `password_reset`,
 * which request is counted. Reset requests are counted per normalised e-mail
 * address, are never "successful" and so are forgotten only when their window
 * ends.
 */
export type CustomerAuthenticationFactor = 'password' | 'second_factor' | 'password_reset';

/** One attempt to prove a credential of a customer account. */
export interface CustomerAuthenticationAttempt extends CustomerAuthenticationOrigin {
  readonly factor: CustomerAuthenticationFactor;
  /**
   * The normalised e-mail address for a password or a reset request — which
   * may belong to no account at all — and the customer account id for a
   * second factor.
   */
  readonly account: string;
}

/** What the credential check found. */
export interface CustomerAuthenticationCheckResult {
  readonly ok: boolean;
  /** The account the attempt was made against, when there is one. */
  readonly customerAccountId?: string;
}

/**
 * The throttle on repeated wrong customer credentials.
 *
 * Container name: `customerAuthenticationThrottlePort`. Owner:
 * `customer_accounts`.
 *
 * The customer twin of `AdminAuthenticationThrottlePort`, with the same
 * `verify` semantics — 429 `CUSTOMER_AUTHENTICATION_THROTTLED` with
 * `Retry-After` and `details.retryAfterSeconds` while a delay runs, without
 * running `check`; 503 `CUSTOMER_AUTHENTICATION_UNAVAILABLE` when the
 * counters cannot be reached — and one difference: **the client address is
 * not counted**. The storefront signs shoppers in from its own server, so
 * every attempt reaches the backend from the same address and a per-address
 * counter would let one shopper's typos hold up every other. A stranger is
 * held to the account counter; a known device to its own.
 *
 * `issueKnownDevice` mints the value of the known-device cookie after a
 * **completed** sign-in; `null` means the account is gone or blocked. The
 * value stops being honoured when the account's password changes.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`.
 */
export interface CustomerAuthenticationThrottlePort {
  verify(
    attempt: CustomerAuthenticationAttempt,
    check: () => Promise<CustomerAuthenticationCheckResult>,
  ): Promise<boolean>;
  issueKnownDevice(customerAccountId: string): Promise<string | null>;
}

/**
 * Container name: `customerAuthPort`. Owner: `customer_accounts`.
 *
 * (It said `customerAuthService` until issue #192. That name is registered too,
 * for the `CustomerAuthService` **class**, which returns the `CustomerAccount`
 * entity; it stays registered because this adapter is built over it. `customers/backend.ts` was the last consumer outside the module
 * and resolves `customerAuthPort` since issue #195 — which was **not** the
 * record-over-a-class trap {@link AddressServicePort} describes: it typed that
 * resolution against a direct class-type import, an ordinary FR-011 edge that
 * happened to sit on the same container name.)
 *
 * Consumed by `customers` and `organizations`, which own the storefront login,
 * registration and self-service routes over these accounts.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
/** Where a customer's password change came from. */
export interface CustomerChangePasswordContext {
  /** The raw session cookie the request carried. */
  sessionCookieValue?: string | undefined;
  /**
   * The **verified** known-device cookie of the request, when it carried one
   * (see {@link CustomerAuthenticationOrigin}). The current password is checked
   * through the customer authentication throttle, under the account's e-mail
   * address — the sign-in form's budget — so this decides whether the device's
   * own budget applies.
   */
  knownDevice?: string | undefined;
}

export interface CustomerAuthPort {
  login(input: CustomerLoginInput): Promise<CustomerLoginOutcome>;
  /**
   * A successful change ends every other session of the account, retires its
   * outstanding reset tokens and withdraws the logins it had begun. The
   * session `context.sessionCookieValue` resolves to is kept when it is a
   * session of this very account; without it there is none to spare.
   */
  changePassword(
    customerAccountId: string,
    currentPassword: string,
    newPassword: string,
    context?: CustomerChangePasswordContext,
  ): Promise<void>;
  /**
   * Ends the session with this id, whoever holds it.
   *
   * @deprecated since 0.115.0; use {@link CustomerAuthPort.logoutByCookie} instead.
   */
  logout(sessionId: string): Promise<void>;
  /**
   * Ends the session the raw session cookie proves — its id and its token
   * both. A value that resolves to no session (a token that does not match, an
   * ended session, a bare id) ends nothing, so a sign-out route answers it as
   * it answers a request with no cookie.
   */
  logoutByCookie(sessionCookieValue: string): Promise<void>;
}

/**
 * Container name: `passwordResetService`. Owner: `customer_accounts`.
 *
 * `issueResetToken` returns `{ rawToken: null }` for an unknown address on
 * purpose — the caller must not be able to tell an unknown e-mail from a known
 * one.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerPasswordResetPort {
  /**
   * Counts one self-service reset request for the normalised address in the
   * customer authentication throttle and reads no account, so it does the same
   * work whether or not an account has the address. Rejects with 429
   * `CUSTOMER_AUTHENTICATION_THROTTLED` once the address has asked too often.
   * Issue #1422: the storefront request calls this and queues the rest.
   */
  countResetRequest(email: string, context?: CustomerAuthenticationOrigin): Promise<void>;
  /**
   * Looks the normalised address up and, when an account has it, retires every
   * earlier unconsumed token of the account and mints a new one;
   * `{ rawToken: null }` otherwise. Not counted in the throttle — the request
   * that asked for it was, through {@link countResetRequest}. Issue #1422: the
   * queue consumer that sends the link calls this.
   */
  issueResetToken(email: string): Promise<{ rawToken: string | null }>;
  /**
   * An operator's reset request for one account, by its id (issue #2474). Runs
   * as the `customer_account.password_reset_requested` Command, which retires
   * every earlier unconsumed token of the account, mints a new one and writes
   * the one audit entry — naming the actor of the current TenantContext, with
   * no state — in the same transaction. Counted in the customer authentication
   * throttle exactly as {@link countResetRequest} counts, under the account's normalised
   * e-mail address, so it shares that budget with the account holder's own
   * requests and rejects with 429 `CUSTOMER_AUTHENTICATION_THROTTLED` once the
   * address has asked too often; a refused request mints nothing and writes
   * nothing. An id no live account has answers `{ rawToken: null }`, counted
   * nowhere. `recipientEmail` is the address the token is bound to: the link
   * goes there.
   */
  issueResetTokenForAccount(
    customerAccountId: string,
  ): Promise<{ rawToken: string | null; recipientEmail?: string }>;
  /**
   * Looks the normalised address up and, when an account has it, writes one
   * `customer_account.authentication_throttled` audit entry for it
   * (`stateAfter: { factor: 'password_reset', retryAfterSeconds }`);
   * `{ recorded: false }` and nothing written otherwise. Not counted in the
   * throttle. Owner ruling of 2026-12-09: the queue consumer calls this for a
   * reset request the throttle refused, so the request itself reads no account.
   */
  recordResetRequestThrottled(
    email: string,
    details: { readonly retryAfterSeconds: number },
  ): Promise<{ recorded: boolean }>;
  /**
   * Sets the new password and answers what the link proved: whoever opened it
   * reads the mailbox it was sent to, so `provenEmail` is that address (issue
   * #3174). A link works only while the account has that address; otherwise it
   * is refused as an expired one is (400 `TOKEN_INVALID_OR_EXPIRED`). This port does not
   * stamp the account; the caller has the address verified, naming
   * `provenEmail` as the expected one.
   */
  redeemReset(rawToken: string, newPassword: string): Promise<CustomerPasswordResetResult>;
  /** {@link redeemReset} for a caller that does not need what the link proved. */
  confirmReset(rawToken: string, newPassword: string): Promise<void>;
}

/** What a completed password reset proved. */
export interface CustomerPasswordResetResult {
  readonly customerAccountId: string;
  /** The account's address, when the link was sent to it; `null`: the token names no address. */
  readonly provenEmail: string | null;
}

/**
 * Container name: `customerPasswordStatePort`. Owner: `customer_accounts`.
 *
 * Whether the account has a password its holder can actually use — issue #222.
 *
 * `passwordHash` cannot answer that and never travels anyway: it is NOT NULL
 * for every account, because federated auto-create mints a random one to keep
 * the column satisfied. So a consumer asking "is there another way into this
 * account" over `password_hash is not null` gets `true` for exactly the
 * accounts where it is false.
 *
 * Deliberately not a field on {@link CustomerAccountRecord}. That record is
 * read by nineteen modules; the state of a credential is a question one module
 * asks — `mfa`, before severing an account's last federated identity — and a
 * targeted port is what keeps it that way.
 *
 * The date rather than a boolean, because the one is derivable from the other
 * and an account surface that wants to show *when* a password was set should
 * not need a second method for it. `null` means no such password is on record:
 * either none was ever set, or the row predates the column.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerPasswordStatePort {
  /** `null` for an unknown id as well — an account nobody can find has no password on record. */
  passwordSetAt(customerAccountId: string): Promise<Date | null>;
}

/**
 * Container name: `customerPasswordVerificationPort`. Owner: `customer_accounts`.
 *
 * Does the stored credential of this account match the password presented?
 * The customer-side twin of {@link AdminPasswordVerificationPort}, asked by
 * the same consumer for the same reason: `mfa`'s step-up re-verification,
 * before it disables a second factor.
 *
 * Deliberately **not** {@link CustomerAuthPort.login}, which is a different
 * operation wearing similar arguments — it takes an e-mail, mints a session,
 * stamps `lastLoginAt` and runs the login side effects. Step-up already knows
 * who is asking and wants none of that.
 *
 * Deliberately **not** {@link CustomerPasswordStatePort} either, though both
 * are credential questions one module asks: `passwordSetAt` answers "is there
 * another way into this account" for an account-severing decision, and
 * conflating the two would put a comparison against a caller-supplied secret
 * on a port whose method takes no secret.
 *
 * `false` for an unknown id as well — an account nobody can find has no
 * password to match. It is a lookup by id and nothing else: whether the caller
 * may act as that account at all is the session layer's question, asked before
 * this one.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerPasswordVerificationPort {
  /**
   * `context` says where the request came from, when the caller knows. The
   * comparison goes through {@link CustomerAuthenticationThrottlePort}, under
   * the account's e-mail address, so repeated wrong passwords here are limited
   * together with the ones typed at sign-in, and the call rejects with 429
   * `CUSTOMER_AUTHENTICATION_THROTTLED` while a wait is running.
   */
  verifyPassword(
    customerAccountId: string,
    password: string,
    context?: CustomerAuthenticationOrigin,
  ): Promise<boolean>;
}

/**
 * Container name: `customerRollupScopePort`. Owner: `customer_accounts`.
 *
 * Feature 056 (T032) — whether a customer login widens from single-org to its
 * organization's subtree, and the widened id set when it does. Derived from the
 * authenticated actor and never from request inputs (Principle XI).
 *
 * **Its consumer is a composition root, which is why the shape is unusual.**
 * The per-request tenant-context builder is where the answer is needed, and the
 * question has two halves owned by two modules: the capability flag on the
 * account, which is this module's column, and the tree traversal, which is
 * `organizations`'. The traversal therefore arrives as `subtreeIds` rather than
 * being resolved here — the root already holds that module's tree service, and
 * resolving it from this side would be a cross-module reach into a container
 * name no contract publishes.
 *
 * `undefined` means "stay single-org", for both of the reasons it can: the
 * account has no organisation, or it does not hold the capability. A caller
 * that receives it must not widen.
 *
 * The capability read runs under a system scope on the owner's side, because
 * the tenant context is being *established* by the caller and does not exist
 * yet.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerRollupScopePort {
  resolveSubtreeIds(
    customerAccountId: string,
    organizationId: string | null,
    subtreeIds: (organizationId: string) => Promise<string[]>,
  ): Promise<string[] | undefined>;
}

/**
 * Container name: `customerRolePort`. Owner: `customer_accounts`.
 *
 * (It said `roleService` until issue #192. Nothing registers that name; the
 * module's own class is `customerRoleService` and the gated port is this one.
 * A name-keyed sweep had already miscounted this port as unreached because of
 * it — see the Phase-P unreached-port audit, A5.)
 *
 * Consumed by `organizations`, which owns the member-management surface. The
 * "an organisation keeps at least one admin" rule lives on this side of the
 * port, not in the caller.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerRolePort {
  listMembers(organizationId: string): Promise<CustomerAccountRecord[]>;
  /**
   * `customer_account.remove_member`. Refusals: `404 NOT_FOUND`, `409
   * CANNOT_REMOVE_LAST_ADMIN`, `409 VERSION_CONFLICT` (issue #2211: another
   * write changed the member's Organization or role while this one waited for
   * its lock).
   */
  removeMember(organizationId: string, targetCustomerAccountId: string): Promise<void>;
}

// --- organization role assignment (`specs/170-organization-roles/`) -----------

/**
 * Announced on commit whenever an account's organization role changes —
 * `customer_account.change_role` (also as a child of `organization_role.delete`)
 * and `customer_account.promote_organization_admin` (data-model §7). `carts`
 * resets the approval state of a member who gained
 * `carts.order_without_approval` from it (FR-034).
 */
export const CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT =
  'customer_account.organization_role_changed.v1' as const;

export interface CustomerAccountOrganizationRoleChangedEventV1 {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly organizationId: string;
  readonly customerAccountId: string;
  readonly fromRoleId: string;
  readonly toRoleId: string;
}

/** `customer_account.change_role`'s input: the member and the role of its own Organization it moves to. */
export interface CustomerAccountRoleChangeInput {
  readonly organizationId: string;
  readonly customerAccountId: string;
  readonly roleId: string;
  /**
   * Also move a **removed** (soft-deleted) member. Only the reassignment of a
   * deleted role's holders asks for it: the foreign key counts removed accounts
   * as holders, so they must move too. Every other caller leaves it unset, and a
   * removed member answers `404` as an unknown one does.
   */
  readonly includeRemoved?: boolean;
}

/** What `customer_account.change_role` answers. `fromRoleId === toRoleId` when nothing changed. */
export interface CustomerAccountRoleChangeResult {
  readonly organizationId: string;
  readonly customerAccountId: string;
  readonly fromRoleId: string;
  readonly toRoleId: string;
}

/**
 * A Command as the platform's Command Bus runs it, named structurally because
 * this package depends on no platform code and may name no `EntityManager`.
 * The platform's `Command<TResult>` is assignable to it and it to that, so a
 * caller hands it to `commandBus.run` or, as a child, to `ctx.run` unchanged.
 * Its `run` belongs to the bus; a caller never invokes it.
 */
export interface CustomerAccountRoleChangeCommand {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  run(ctx: never): Promise<{ readonly result: CustomerAccountRoleChangeResult }>;
}

/**
 * Container name: `customerAccountRoleCommandPort`. Owner: `customer_accounts`.
 *
 * The role assignment as a **Command factory** (`specs/170-organization-roles/`
 * `contracts/commands-audit-events.md` §2; research R-22): `organizations`
 * deletes a held role by running one `changeRole` Command per holder as a
 * **child** of `organization_role.delete`, through `ctx.run` — on the parent's
 * transaction, each with its own audit entry, all committing or none. No
 * `EntityManager` crosses into a write: the child runs on the one the bus hands
 * it.
 *
 * `changeRole` refuses `404 NOT_FOUND` for an account that is not a live member
 * of the Organization or a role the Organization does not have, and `409
 * CANNOT_DEMOTE_LAST_ADMIN` when it would leave the Organization without an
 * active administrator — counted under a `for update` lock on the holders
 * (research R-29) — and `409 VERSION_CONFLICT` when another write changed the
 * account's Organization or role while it waited for that lock (issue #2211).
 *
 * `holdersOfWithin` lists every account holding the role — blocked and
 * soft-deleted ones included, because the foreign key does not distinguish
 * them — read on the **caller's** `EntityManager` and transaction (issue
 * #2241). It writes nothing, loads nothing into the caller's unit of work and
 * takes no lock: `organization_role.delete` asks it once it holds the
 * Organization `for update`, so the read neither holds a second pooled
 * connection while that lock is held nor misses a holder the caller's own
 * transaction wrote. `holdersOf` is the same read on a connection of its own.
 *
 * `EM` is the caller's MikroORM `EntityManager`; it is a type parameter because
 * this package holds no `@mikro-orm` import (`AdminNotificationRecordPort` is the
 * precedent). A consumer writes `CustomerAccountRoleCommandPort<EntityManager>`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. Whether
 * `customer_accounts` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CustomerAccountRoleCommandPort<EM = unknown> {
  changeRole(input: CustomerAccountRoleChangeInput): CustomerAccountRoleChangeCommand;
  /**
   * Every account holding the role, on a connection of its own.
   *
   * @deprecated since 0.115.0; use {@link CustomerAccountRoleCommandPort.holdersOfWithin} instead.
   */
  holdersOf(organizationId: string, roleId: string): Promise<string[]>;
  /** Every account holding the role, read on the caller's `em` and transaction (issue #2241). */
  holdersOfWithin(em: EM, organizationId: string, roleId: string): Promise<string[]>;
}

/**
 * `customer_account.create` as the platform's Command Bus runs it, named
 * structurally for the reason {@link CustomerAccountRoleChangeCommand} is: the
 * platform's `Command<CustomerAccountRecord>` is assignable to it and it to
 * that, so a caller hands it to `commandBus.run` or, as a child, to `ctx.run`
 * unchanged. Its `run` belongs to the bus.
 */
export interface CustomerAccountCreateCommand {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  run(ctx: never): Promise<{ readonly result: CustomerAccountRecord }>;
}

/**
 * What {@link CustomerAccountMemberCommandPort.prepareCreate} takes: an account's
 * creation input without the two ids a caller may only know inside its own
 * transaction — a registration learns its Organization's *Administrator* role
 * id from the row the Organization's insert wrote.
 */
export type CustomerAccountCreatePreparation = Omit<CustomerAccountCreateInput, 'organizationId' | 'organizationRoleId'>;

/** A prepared account creation: the password is hashed, the Command not yet built. */
export interface PreparedCustomerAccountCreate {
  /**
   * The id the account **will** carry, generated when the creation was
   * prepared (`specs/191-membership-join-requests/` R-10): a caller whose own
   * row must name the account before the child Command runs — a join request —
   * reads it here. Every Command this preparation builds writes this id.
   */
  readonly customerAccountId: string;
  /**
   * The `customer_account.create` Command for that Organization and role. Run
   * top-level or as a child, it refuses
   * `422 ORGANIZATION_PERSONAL`, token `assign_member`, with `details.organizationId` and
   * `organizationName`, when `organizationId` is a personal Organization that is not the
   * account's own — it belongs to the customer it was created for (issues #1407, #2146).
   * Asked first in the Command's run, on its own transaction: nothing is
   * written, and as a child the whole parent rolls back.
   */
  command(target: { organizationId: string; organizationRoleId: string }): CustomerAccountCreateCommand;
}

/** What {@link CustomerAccountEmailVerifiedCommand} answers. */
export interface CustomerAccountEmailVerifiedResult {
  readonly customerAccountId: string;
  /** The account's stamp: the first verification's, which a repeat keeps. */
  readonly emailVerifiedAt: Date;
  /** The account was verified before, so this Command changed nothing. Absent: it was not. */
  readonly alreadyVerified?: boolean;
}

/**
 * `customer_account.email_verified` as the platform's Command Bus runs it,
 * named structurally for the reason {@link CustomerAccountRoleChangeCommand}
 * is: a caller hands it, as a child, to `ctx.run` unchanged. Its `run` belongs
 * to the bus.
 */
export interface CustomerAccountEmailVerifiedCommand {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  run(ctx: never): Promise<{ readonly result: CustomerAccountEmailVerifiedResult }>;
}

/**
 * Container name: `customerAccountMemberCommandPort`. Owner: `customer_accounts`.
 *
 * The account's writes another module's Command runs as its **child**, as
 * **Command factories** — the capability `module-composition.md` item 2a.9
 * allows beside {@link CustomerAccountCommandPort}, whose every call is a
 * transaction of its own. No `EntityManager` crosses.
 *
 * - The account creation (`specs/176-command-hooks-outbox/` FR-002, FR-005,
 *   `contracts/registration-command.md`): `organizations` creates a
 *   registration's first account as a child of `organization.register`
 *   through `ctx.run`, so the Organization and its administrator commit
 *   together or not at all, each with its own audit entry.
 *
 *   `prepareCreate` hashes the password **now**, outside any transaction — the
 *   hash's cost is deliberate and must never run while a transaction holds the
 *   caller's rows — and the Command it later builds only writes. The Command
 *   refuses `409 EMAIL_ALREADY_REGISTERED` from its pre-check and from the
 *   unique index, inside its run, and (issue #2146) refuses
 *   `422 ORGANIZATION_PERSONAL`, token `assign_member`, with
 *   `details.organizationId` and `organizationName`, when the target is a
 *   personal Organization that is not the account's own — it belongs to the
 *   customer it was created for (#1407). The rule is read on the Command's own
 *   transaction, so an Organization the caller wrote earlier in it is seen: a
 *   join request's personal Organization, provisioned for the prepared id,
 *   takes that account and no other. {@link CustomerAccountCommandPort.create}
 *   runs this same Command, top-level, so the creation has one implementation
 *   (FR-004).
 * - The e-mail verification stamp (issue #2128): `organizations`' verification
 *   link runs it as a child of `organization.email_verified`, so the stamp, the
 *   token's consumption and both entries commit together.
 *   {@link CustomerAccountCommandPort.markEmailVerified} runs this same
 *   Command, top-level.
 *
 * **Owner off:** the seam fails closed, as {@link CustomerAccountRoleCommandPort} does.
 */
export interface CustomerAccountMemberCommandPort {
  prepareCreate(input: CustomerAccountCreatePreparation): Promise<PreparedCustomerAccountCreate>;
  /**
   * `customer_account.email_verified` for `customerAccountId`, for the caller
   * to run as a child through `ctx.run`. It stamps `verifiedAt` and records one
   * entry (`{ emailVerifiedAt: null }` → the stamp); an account already
   * verified keeps its first stamp and records nothing. Refuses `404
   * NOT_FOUND` for an id no account has, inside its run, which fails the
   * caller's Command.
   *
   * `expectedEmail` is the address the caller has proof of, as
   * the account stores it: the Command compares it under the account's row lock
   * and refuses `400 TOKEN_INVALID_OR_EXPIRED` when it has another by then. Absent,
   * the account's current address is stamped, whatever it is.
   */
  markEmailVerifiedCommand(
    customerAccountId: string,
    input: { readonly verifiedAt: Date; readonly expectedEmail?: string },
  ): CustomerAccountEmailVerifiedCommand;
}

// --- the lifecycle surface `customers` runs ----------------------------------

/**
 * A standalone (org-less) self-registration, as `customers` asks for one.
 *
 * The **plain** password crosses, for the reason
 * {@link CustomerAccountCreateInput} gives: hashing belongs on the owner's
 * side of the port, and a caller that hashes is a caller that has to be told
 * which algorithm the owner uses and be trusted to keep using it.
 *
 * There is no `organizationId`, and since D-178 that is not because the account
 * is created without one. The owner provisions the individual's personal
 * organisation and writes the account **in one transaction**, so the caller has
 * no organisation to supply and no window in which to supply it: the account
 * row and its tenant either both exist or neither does. Before D-178 the two
 * were separate units of work and a failure between them left a committed
 * account with `organization_id = NULL` that nothing retried.
 */
export interface CustomerAccountStandaloneCreateInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  /** Issue #652 — as {@link CustomerAccountCreateInput.preferredLanguage}. */
  preferredLanguage?: string | null;
}

/**
 * Who moves an account between Organizations, and the role it holds there
 * (`specs/170-organization-roles/` research R-34).
 *
 * `organizationRoleId` is a role of the **destination** Organization and is
 * written in the same statement as the Organization: the composite foreign key
 * refuses the previous Organization's role. The caller resolves it — the
 * destination's *Administrator* for a personal Organization (from the
 * provisioning answer), else the destination's predefined role of the kind the
 * account held (owner ruling PR-11).
 */
export interface CustomerAccountOrganizationMoveInput {
  /**
   * @deprecated since 0.114.0; ignored — the move's actor is the ambient one (Principle XIII,
   * `specs/191-membership-join-requests/` research R-3).
   */
  actorAdminUserId: string;
  organizationRoleId: string;
}

/** Which lifecycle bucket the admin customer list is asking for. */
export type CustomerAccountLifecycleStatus = 'active' | 'blocked' | 'deleted';

/**
 * The admin customer list's filter, as plain data.
 *
 * `allowedOrganizationIds` is `null` for a platform administrator — the
 * unscoped read — and otherwise the organisations the acting staff member may
 * see, in which case org-less accounts are visible too (a standalone customer
 * belongs to nobody's territory, so it belongs to everybody's). Expressing the
 * scope as a nullable list rather than an `isPlatformAdmin` flag keeps the
 * authority decision in `customers`, which is where the sales-rep scope is
 * resolved.
 */
export interface CustomerAccountAdminSearchCriteria {
  /** Substring match over e-mail, first name and last name; `%`, `_` and `\` are not wildcards. */
  q?: string | undefined;
  /**
   * Which fields `q` is matched against — the admin global search's field
   * selection (`specs/150-admin-global-search/`). `name` is the first or the
   * last name.
   *
   * Absent ⇒ today's behaviour: e-mail, first name and last name, newest first.
   * Present ⇒ only the named fields, and rows ordered by relevance: an e-mail
   * equal to `q`, then one starting with it, then the most recently changed.
   * An empty list matches nothing.
   */
  qFields?: readonly ('email' | 'name')[] | undefined;
  /**
   * Leave out deleted **and anonymized** accounts whatever `status` says.
   * Absent ⇒ today's behaviour (the default view leaves out deleted accounts
   * only).
   */
  excludeDeleted?: boolean | undefined;
  status?: CustomerAccountLifecycleStatus | undefined;
  organizationId?: string | undefined;
  customerGroupId?: string | undefined;
  allowedOrganizationIds: readonly string[] | null;
  /**
   * Issue #1903 — the admin list's custom-field filters, as the one id
   * sub-select `custom_fields`' {@link CustomFieldListFilterCondition} port
   * built over this module's table. The caller resolves it (`customers`
   * declares the edge to `custom_fields`; this module does not), and this
   * search intersects it with its own tenant-scoped statement, so it narrows
   * the reachable set and never widens it. Absent or `null` ⇒ no narrowing.
   */
  customFieldCondition?: CustomFieldListFilterCondition | null | undefined;
  page: number;
  pageSize: number;
}

export interface CustomerAccountAdminSearchResult {
  rows: CustomerAccountRecord[];
  total: number;
}

/**
 * Container name: `customerAccountAdminSearchPort`. Owner: `customer_accounts`.
 *
 * The paginated, filtered read behind the admin customer list (feature 040,
 * US5). Deliberately **not** a method on {@link CustomerAccountReadPort}: that
 * port is what nineteen modules resolve and it is the union of what they all
 * ask, whereas this is one screen's query — the same argument
 * {@link CustomerPasswordStatePort} is separate for.
 *
 * It is one method rather than a set of primitives because the filter, the
 * ordering and the page have to be one SQL statement: a caller that narrows a
 * page after the fact returns fewer rows than it asked for, and one that pages
 * after narrowing reads the whole table.
 *
 * The policy stays with the caller. This port takes the organisations the
 * actor may see; it does not decide who that is.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerAccountAdminSearchPort {
  search(criteria: CustomerAccountAdminSearchCriteria): Promise<CustomerAccountAdminSearchResult>;
}

/**
 * Container name: `customerAccountLifecycleWritePort`. Owner: `customer_accounts`.
 *
 * What is left of the account lifecycle `customers` ran over this module's
 * table: the two Organization moves an operator makes on a customer. They are
 * a Membership concern, which `specs/191-membership-join-requests/` moves to
 * `membershipPort`.
 *
 * The other lifecycle writes and reads this port carried — `createStandalone`,
 * `block`, `unblock`, `softDelete`, `restore`, `setCustomerGroup`,
 * `setCustomFieldValues`, `anonymize`, `listDueForAnonymization` and
 * `hasDueForAnonymization` — were deprecated in 0.113.0 and removed in 0.114.0
 * (`specs/186-aggregate-ports/` US12): the writes are
 * {@link CustomerAccountCommandPort}'s and the two reads
 * {@link CustomerAccountReadPort}'s.
 *
 * **The policy stays with the caller and the audit row comes here.** Whether a
 * staff member may act on this customer is `customers`' question; each method
 * is a single unit of work on this table alone (D-78 rule 1) with the one audit
 * row that describes it. No `EntityManager` crosses.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `customer_accounts` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CustomerAccountLifecycleWritePort {
  /**
   * Moves the account into `organizationId`, recording
   * `customer_account.organization_assigned`.
   *
   * The parameter was `string | null` until D-178, and the `null` meant "detach
   * this account, leaving it standalone" — a durable row with no tenant, which
   * Principle XI forbids and `customer_accounts.organization_id NOT NULL` now
   * refuses at the column. What an operator detaching a member actually wants
   * is {@link detachToPersonalOrganization} below.
   *
   * Runs the membership Command `customer_account.organization.change` with
   * `source: 'operator'`, which records its own entry under that action, and
   * so its refusals: moving the account into another customer's personal
   * Organization is `422 ORGANIZATION_PERSONAL`, token `assign_member`
   * (issues #1407, #2146).
   *
   * @deprecated since 0.114.0; use {@link MembershipPort.changeOrganization} instead.
   */
  setOrganization(
    customerAccountId: string,
    organizationId: string,
    input: CustomerAccountOrganizationMoveInput,
  ): Promise<CustomerAccountRecord>;

  /**
   * D-178 — the operator's "this person no longer belongs to that company",
   * expressed as the move it has to be rather than as the detach it used to be.
   *
   * `personalOrganizationId` is the account's own personal organisation, which
   * the caller obtains from
   * `PersonalOrganizationPort.provisionPersonalOrganization`; passing anything
   * else is a plain assignment and belongs in {@link setOrganization}. It is a
   * separate method rather than a flag because each write on this port owns one
   * audit verb, and this one keeps `customer_account.organization_unassigned` —
   * the verb an operator's history already reads, now describing what really
   * happened.
   *
   * Runs the membership Command in the mode `detach_to_personal`, recorded as
   * `customer_account.organization.change`; `personalOrganizationId` must be
   * the account's own personal Organization, else `409 VALIDATION_FAILED`.
   *
   * @deprecated since 0.114.0; use {@link MembershipPort.detachToPersonal} instead.
   */
  detachToPersonalOrganization(
    customerAccountId: string,
    personalOrganizationId: string,
    input: CustomerAccountOrganizationMoveInput,
  ): Promise<CustomerAccountRecord>;
}

// --- the CustomerAccount aggregate port (`specs/186-aggregate-ports/` US3) -----

/**
 * Container name: `customerAccountCommandPort`. Owner: `customer_accounts`
 * (`specs/186-aggregate-ports/`, D-293, issue #1822).
 *
 * The CustomerAccount aggregate's write port: each method runs one audited
 * Command, the one the admin route for the same operation runs, with the
 * ambient actor — an administrator inside an admin request (or under
 * `withSystemScopeActingFor`), the `system` actor under `withSystemScope` in a
 * worker. **No permission is checked** — the caller is the gate; never resolve
 * it for a route under a customer session. Call it after your own commit: each
 * call is a transaction of its own.
 *
 * Two anonymous storefront flows do resolve it, and each runs its own gate
 * first (`specs/186-aggregate-ports/` research R-17.5, and finding 9 of
 * `contracts/customer-account-command-port.md`; issue #1966): the registration
 * `POST /api/v1/customers/register` (`customers`) calls `createStandalone`, and
 * the invitation acceptance (`organizations`), gated by its token, calls
 * `create`. Both pass `buyerSelfService` — the caller's own
 * `BuyerSelfServiceCallGrant` (`specs/189-command-middleware/` D-296.15) —
 * and run under the anonymous `system` actor. The e-mail verification link no longer calls this port: it runs
 * `customerAccountMemberCommandPort.markEmailVerifiedCommand` as a child of its
 * own Command (issue #2128).
 *
 * The admin surface over accounts belongs to two other modules — `customers`
 * (`/api/v1/admin/customers/…`) and `organizations`
 * (`/api/v1/admin/organizations/:id/members/…`) — and both run their writes
 * through this port, so an operator's click and a server-side call record the
 * same entry and fire the same command hooks.
 *
 * What the route does beside its write happens here too: `block` and
 * `softDelete` end the account's sessions once the write has committed (best
 * effort: a failure is logged, the write stands), and `anonymize` announces
 * `customer_account.anonymized.v1` after its commit, on the transition only.
 * The admin routes' own gates are not here: the `customers:manage` permission,
 * the sales representative's reach over the account's Organization, the
 * member routes' `expectedUpdatedAt`, and `customers`' restore window
 * (`customers.deletion_retention_days`, which refuses a restore before the
 * sweep has reached the account) are the caller's.
 *
 * **Refusals** are the platform's `HttpError` with its `code`: `422
 * VALIDATION_FAILED` for an input outside the admin route's limits, a `404` for
 * an unknown, removed or malformed id (`CUSTOMER_NOT_FOUND` on the methods
 * `customers` serves, `NOT_FOUND` on the ones `organizations` serves — each the
 * code its route has always answered), and each method's own below. A block or
 * a deletion that would leave a company Organization without an active,
 * unblocked *Administrator* is refused `409 ORG_OWNER_DEPLETION`, counted under
 * a lock on the holders; a personal Organization's sole member may be blocked
 * and deleted (owner ruling PR-3). Issue #2211 — a block, a deletion, a role
 * change and a member's removal are refused `409 VERSION_CONFLICT` when another
 * write changed the account's Organization or role while they waited for that
 * lock; it is not the `expectedVersion` check, which an account has none of.
 *
 * **Options** ({@link AggregateCommandOptions}): an account has no `version`
 * column, so `expectedVersion` is ignored by every method. `source` is
 * recorded as the audit entry's `callerSource`, beside the actor; a code outside
 * `aggregateCommandSourceSchema` is refused `422 VALIDATION_FAILED` before
 * anything is read or written. `extensions` reaches the command hooks of the
 * action; a key no present hook module claims is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written (no
 * CustomerAccount action is declared hookable yet, so today every key is).
 *
 * **Not offered, deliberately**: moving an account between Organizations —
 * `setOrganization`, `detachToPersonalOrganization`, `attachToOrganization` —
 * is the Membership concern (`membershipPort`,
 * `specs/191-membership-join-requests/`); password change and reset, sign-in
 * and its throttle, and federated sign-up are authentication flows, not
 * lifecycle writes an integration performs; a sign-in's preferred-language
 * capture stays `customerAccountPreferencePort.captureIfUnset`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. Whether
 * `customer_accounts` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CustomerAccountCommandPort {
  /**
   * `customer_account.create` — an account of `organizationId` holding
   * `organizationRoleId`, the password hashed here, before the transaction.
   * Refusals: `409 EMAIL_ALREADY_REGISTERED`; `422 ORGANIZATION_PERSONAL`,
   * token `assign_member`, with `details.organizationId` and
   * `organizationName`, when `organizationId` is a personal Organization —
   * it belongs to the customer it was created for, and a new account is never
   * that customer (issue #2146). Refused inside the Command, before anything is
   * written.
   *
   * `options.buyerSelfService` (`specs/193-admin-form-extensions/` D-300.10;
   * `specs/189-command-middleware/` D-296.15): this create is a buyer's own
   * storefront write — the invitation acceptance. It is the grant
   * `ctx.buyerSelfServiceCallGrant('customer_account.create')` returned to a
   * module whose manifest lists the action in `buyerSelfServiceCalls`; the
   * owner checks it before anything is built and then puts its own grant on the
   * Command, so a deployment's tightened field rule does not refuse the invitee
   * (D-300.3). Anything else — a bare `true`, a copy, another action's or
   * another composition's grant, the owner's own grant — is refused
   * `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`, and nothing is written.
   * Ignored under an operator or an API key. Never pass it on an operator path.
   */
  create(
    input: CustomerAccountCreateInput,
    options?: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant },
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.register_standalone` — an individual's account and its
   * personal Organization, in one transaction (D-178); the Organization's
   * channel is the current request's sales channel, the default one outside a
   * request. Refusals: `409 EMAIL_ALREADY_REGISTERED`.
   *
   * `options.buyerSelfService` (`specs/193-admin-form-extensions/` D-300.10 as
   * amended by D-300.31): this call is a buyer's own storefront registration.
   * It is the caller's grant (`specs/189-command-middleware/` D-296.15), from
   * `ctx.buyerSelfServiceCallGrant('customer_account.register_standalone')`;
   * the owner checks it and puts its own grant on the Command, so a
   * deployment's tightened field rule does not refuse the visitor (D-300.3).
   * Anything else, a bare `true` included, is refused
   * `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` before anything is written.
   * Only the storefront caller passes it; without it a `system` caller is
   * bound. Ignored under an admin or an API key.
   */
  createStandalone(
    input: CustomerAccountStandaloneCreateInput,
    options?: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant },
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.update_profile` — an absent field is left as it is; a
   * changed e-mail clears `emailVerifiedAt`. Refusals: `404 NOT_FOUND`,
   * `409 EMAIL_ALREADY_REGISTERED`.
   */
  updateProfile(
    id: string,
    patch: CustomerAccountProfilePatch,
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.blocked` — then the account's sessions end. Idempotent:
   * an account already blocked is answered unchanged and nothing is recorded.
   * `reason` is at most 1000 characters. Refusals: `404 CUSTOMER_NOT_FOUND`,
   * `409 ORG_OWNER_DEPLETION`, `409 VERSION_CONFLICT`.
   */
  block(
    id: string,
    input: { readonly reason?: string | null },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /** `customer_account.unblocked` — idempotent, the same way round. Refusals: `404 CUSTOMER_NOT_FOUND`. */
  unblock(id: string, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.deleted` — the soft delete; then the account's sessions
   * end. Refusals: `404 CUSTOMER_NOT_FOUND`, `409 CUSTOMER_ALREADY_DELETED`,
   * `409 ORG_OWNER_DEPLETION`, `409 VERSION_CONFLICT`.
   */
  softDelete(id: string, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.restored`. Refusals: `404 CUSTOMER_NOT_FOUND`,
   * `409 CUSTOMER_NOT_DELETED`, `409 CUSTOMER_RESTORE_WINDOW_ELAPSED` once the
   * account is anonymised.
   */
  restore(id: string, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.group_assigned` — `null` clears the direct group; the
   * Organization's own group still applies. Refusals: `404 CUSTOMER_NOT_FOUND`.
   */
  setCustomerGroup(
    id: string,
    input: { readonly customerGroupId: string | null },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer.custom_fields.update` — the caller's read-modify-write over the
   * bag, between this module's load and its write ({@link CustomFieldMerge});
   * the entry names the keys that changed. Refusals: `404 NOT_FOUND`, and
   * whatever `merge` throws, unchanged.
   */
  setCustomFieldValues(id: string, merge: CustomFieldMerge, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /** `customer_account.set_subtree_rollup`. Refusals: `404 NOT_FOUND`. */
  setSubtreeRollup(
    id: string,
    input: { readonly enabled: boolean },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.promote_organization_admin`, recorded against the
   * Organization — the break-glass path, with no last-administrator guard.
   * Idempotent. Refusals: `404 NOT_FOUND`, `409 VERSION_CONFLICT` (issue #2234:
   * another write changed the account's Organization or role while this one
   * waited for its lock).
   */
  promoteToOrganizationAdmin(id: string, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.email_verified` — idempotent: a second call keeps the
   * first timestamp and records nothing. Refusals: `404 NOT_FOUND`.
   */
  markEmailVerified(
    id: string,
    input: { readonly verifiedAt: Date },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.change_role`, recorded against the Organization — a role
   * of the account's own Organization; holding it already records nothing.
   * Refusals: `404 NOT_FOUND` (the member, or a role the Organization does not
   * have — also one deleted while the change waited, issue #2234), `409
   * CANNOT_DEMOTE_LAST_ADMIN`, `409 VERSION_CONFLICT`.
   */
  changeRole(
    id: string,
    input: { readonly organizationRoleId: string },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.set_preferred_language` — overwrites the stored value
   * with `language`, a BCP-47 tag the caller has checked against the sales
   * channel it means and passes in that channel's spelling; stored as given.
   * The entry names the field and its own `source`, `null` for this method,
   * never the tag; the caller's code is the entry's `callerSource` (issue #2672). Refusals:
   * `404 NOT_FOUND`.
   */
  setPreferredLanguage(
    id: string,
    input: { readonly language: string },
    options?: AggregateCommandOptions,
  ): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.remove_member`, recorded against the Organization — the
   * member's soft delete. Refusals: `404 NOT_FOUND`,
   * `409 CANNOT_REMOVE_LAST_ADMIN`, `409 VERSION_CONFLICT`.
   */
  removeMember(id: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `customer_account.anonymized` — irreversibly scrubs the account's personal
   * data; the retention sweep's last step (issue #800), whose `anonymizedAt`
   * takes the account off {@link CustomerAccountReadPort.listDueForAnonymization}.
   * The row is locked before `anonymizedAt` is read (issue #857), so two
   * concurrent calls scrub, record and announce it once.
   *
   * It clears the e-mail, both names, the credentials, every custom field
   * value, the operator's block reason (the block itself stays) and the
   * preferred language, and records `stateBefore: { anonymizedAt: null,
   * customFieldKeys, hadBlockReason }` — none of the erased data (#802, #843).
   * `customer_account.anonymized.v1` is announced after the commit, on the
   * transition only. An account an earlier scrub left residue on is finished
   * once, with one more entry whose `stateBefore.anonymizedAt` is the first
   * scrub's time, and no second announcement; a fully anonymised account is
   * answered unchanged and nothing is recorded. Refusals:
   * `404 CUSTOMER_NOT_FOUND`.
   */
  anonymize(id: string, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
  /**
   * `customer_account.history_redaction_recorded` (issue #3585) — records
   * `version`, the redaction rules that erased the account's audit history;
   * the retention sweep calls it once a redaction has succeeded. It only
   * raises: an account at `version` or above is answered unchanged and nothing
   * is recorded. The entry holds the old and the new version only, and nothing
   * is announced. Refusals: `404 CUSTOMER_NOT_FOUND`, `422 VALIDATION_FAILED`
   * (a version that is not an integer from 1 to 32767).
   */
  recordHistoryRedaction(id: string, version: number, options?: AggregateCommandOptions): Promise<CustomerAccountRecord>;
}

// --- effective customer group ------------------------------------------------

/**
 * D-287 P0 — the one customer-group rule every pricing path applies, and the
 * one the megamenu's customer-group audience reads (feature 168, plan R-5):
 *
 *     effective group = explicit ?? customer.customerGroupId ?? organization.customerGroupId ?? null
 *
 * `explicit` is a group a caller already resolved for the customer (the quote
 * reference price and the admin order preview pass one); otherwise the signed-in
 * customer's own group overrides the organisation's (feature 040 R6). Before
 * this, listings, the product page and the cart passed the organisation alone
 * and priced on its group while quotes and the admin preview honoured the
 * customer's — the same buyer met different winning lists
 * (`specs/pricing/read-paths-and-performance.md` §2.2).
 *
 * The customer's group counts only when the account belongs to the
 * organisation the resolution is for. An account named beside another tenant's
 * organisation is ignored rather than allowed to price that tenant's lists on
 * its group (the same mismatch `BuyerLinePriceService` refuses outright).
 */
export function effectiveCustomerGroupId(input: {
  explicit?: string | null;
  customer?: { organizationId?: string | null; customerGroupId?: string | null } | null;
  organization?: { id: string; customerGroupId?: string | null } | null;
}): string | null {
  if (input.explicit) return input.explicit;
  const organization = input.organization ?? null;
  const customer = input.customer ?? null;
  if (customer && (customer.organizationId ?? null) === (organization?.id ?? null)) {
    if (customer.customerGroupId) return customer.customerGroupId;
  }
  return organization?.customerGroupId ?? null;
}
