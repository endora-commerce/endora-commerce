import { z } from 'zod';
import type { OrganizationMergePreview, OrganizationMergeRecord } from './organizations.merge.js';
import {
  addressSnapshotSchema,
  isoDateTimeSchema,
  uuidSchema,
} from './common.js';
import { fulfilmentStrategySchema, type FulfilmentStrategy } from './inventory.js';
import { openChoice } from './lenient-query.js';
import { organizationRoleRefSchema } from './organization-roles.js';
import { paginationSchema } from './pagination.js';
import { SalesChannelOptionSchema } from './sales-channels.js';
import { foldDiacritics } from './text-normalization.js';
import {
  registryLookupIdSchema,
  vatValidationOutcomeSchema,
  vatValidationProviderSchema,
} from './organization-registry-lookup.js';
import { EntityExtensionsInputSchema, ExtensionAttributesSchema } from './schema-extensions.js';
import { organizationModerationSummarySchema } from './organizations.moderation-policy.js';
import { customFieldValuesSchema } from './custom-fields.js';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';

/**
 * Organizations, customer accounts, addresses, invitations — Source of truth
 * per Principle V. Drives US2 + US3.
 * See specs/001-b2b-platform-foundation/contracts/organizations.contract.md.
 */

// --- Primitives --------------------------------------------------------------

/**
 * Organization lifecycle status (feature 026 consolidation).
 *
 *  - `pending_verification` — newly registered, blocks transactions until
 *    moderator approves (manual moderation mode) or auto-activated.
 *  - `active` — may transact normally.
 *  - `blocked` — operator-blocked (replaces the legacy `suspended`); the
 *    Organization cannot place Orders or Quote Requests; reversible.
 *  - `rejected` — moderator rejected at registration; terminal.
 */
export const organizationStatusSchema = z.enum([
  'pending_verification',
  'active',
  'blocked',
  'rejected',
]);
export type OrganizationStatus = z.infer<typeof organizationStatusSchema>;

export const vatStatusSchema = z.enum(['vat_payer', 'vat_exempt', 'reverse_charge']);
export type VatStatus = z.infer<typeof vatStatusSchema>;

/**
 * Feature 056 — per-organization credit-inheritance mode. Platform-admin only.
 *
 *  - `shared_pool` — a descendant with no own credit limit draws against the
 *    nearest ancestor's pool; concurrent draws across the subtree are serialized
 *    on the owning ancestor's row (zero double-spend).
 *  - `independent_default` — the inherited amount is each descendant's own
 *    effective limit; draws are independent of siblings.
 *
 * `null` on an Organization ⇒ fall back to the Settings global default
 * (`organizations.hierarchy.credit_inheritance_mode`, factory `shared_pool`).
 */
export const creditInheritanceModeSchema = z.enum(['shared_pool', 'independent_default']);
export type CreditInheritanceMode = z.infer<typeof creditInheritanceModeSchema>;

/**
 * The codes a redacted `organization` audit row keeps (issue #844).
 *
 * Owner: `organizations`; **codes only** — see
 * `CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS` for the rule they extend. This module's
 * snapshots record codes under `provider` and `outcome` (a tax-id validation)
 * and `creditInheritanceMode`; `blockSource` and `countryCode` are kept
 * wherever a writer records them, as they are on the account and the address.
 * `orderConfirmationEmailCount` is the count the `organization.anonymized` row
 * records instead of the addresses: the retention sweep redacts after that row
 * is written, and must leave it as its owner wrote it (issue #844).
 */
export const ORGANIZATION_AUDIT_KEEP_KEYS: readonly string[] = [
  'blockSource',
  'countryCode',
  'creditInheritanceMode',
  'orderConfirmationEmailCount',
  'outcome',
  'provider',
];

export const addressKindSchema = z.enum(['delivery', 'billing']);
export type AddressKind = z.infer<typeof addressKindSchema>;

// --- Resources --------------------------------------------------------------

export const organizationSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  /**
   * `specs/177-tax-id-scope/` — `null` for a personal (B2C) organization, which
   * has no tax ID; a company organization always has one (FR-001, FR-004).
   */
  taxId: z.string().nullable(),
  status: organizationStatusSchema,
  vatStatus: vatStatusSchema,
  /** Feature 051 — true for a single-member personal (B2C) organization. */
  isPersonal: z.boolean().optional(),
  registeredAddress: addressSnapshotSchema.omit({ recipientName: true, phone: true }).extend({
    recipientName: z.string().optional(),
    phone: z.string().optional(),
  }),
  /**
   * Organization-level override of the warehouse-picking (fulfilment) strategy
   * used to reserve stock at order placement. `null` ⇒ inherit (sales-channel
   * setting → platform default). When the strategy is `defined_order`,
   * `fulfilmentStrategyWarehouseOrder` carries the ordered warehouse-id walk.
   */
  fulfilmentStrategy: fulfilmentStrategySchema.nullable().optional(),
  fulfilmentStrategyWarehouseOrder: z.array(uuidSchema).nullable().optional(),
  /**
   * Feature 056 — hierarchy. `parentId` is the self-referential parent FK
   * (`null` ⇒ root). `path` is the server-maintained materialized ancestor path
   * (read-only). `creditInheritanceMode` is the per-org platform-admin override
   * (`null` ⇒ global default). All three are additive; every pre-feature org is
   * a root (`parentId = null`, `path = '/<id>/'`).
   */
  parentId: uuidSchema.nullable().optional(),
  path: z.string().optional(),
  creditInheritanceMode: creditInheritanceModeSchema.nullable().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Organization = z.infer<typeof organizationSchema>;

/**
 * `specs/178-extensible-columns/` FR-051 — an Organization as the admin detail
 * and list reads return it. `extensions` is present only when the request named
 * modules with `?extensions=` (`ExtensionsQuerySchema`): per
 * named module that declares columns on `organizations` with `adminReads` and is
 * present, its declared keys and values; an absent, switched-off or
 * non-exposing module is simply not a key (FR-052).
 */
export const adminOrganizationSchema = organizationSchema.extend({
  /**
   * Present when the Organization has a parent the caller does not reach: `parentId` is then
   * `null` although the Organization is no root. `path` holds only the Organizations the caller
   * reaches, so it starts at the topmost of them. `GET …/:id/ancestors` names the others.
   */
  parentOutOfReach: z.literal(true).optional(),
  /*
   * Issue #599 — the keys every admin organization reply (the list, the detail
   * and each write's answer) has carried, which the contract did not declare.
   * The Admin UI's organization page reads them. Declared optional, so a client
   * that does not read them is unaffected.
   */
  legalName: z.string().nullable().optional(),
  /** Feature 038 (US4) — additional addresses copied on this Organization's order confirmations. */
  orderConfirmationEmails: z.array(z.string()).optional(),
  /** The optimistic-concurrency token the moderation and restriction writes check. */
  version: z.number().int().nonnegative().optional(),
  blockedReason: z.string().nullable().optional(),
  blockedAt: isoDateTimeSchema.nullable().optional(),
  rejectedReason: z.string().nullable().optional(),
  rejectedAt: isoDateTimeSchema.nullable().optional(),
  approvedAt: isoDateTimeSchema.nullable().optional(),
  approvedByAdminUserId: uuidSchema.nullable().optional(),
  /** The latest tax-ID validation; each member is `null` while none has run. */
  vatValidation: z
    .object({
      outcome: vatValidationOutcomeSchema.nullable(),
      provider: vatValidationProviderSchema.nullable(),
      validatedAt: isoDateTimeSchema.nullable(),
      /**
       * Issue #1878 — the automatic retry of a lookup the registry did not answer;
       * `null` when nothing is retried. `nextAttemptAt` is `null` once the
       * automatic attempts have ended without an answer.
       */
      retry: z
        .object({
          nextAttemptAt: isoDateTimeSchema.nullable(),
          /** Automatic attempts made so far, of `maxAttempts`. */
          attempts: z.number().int().nonnegative(),
          maxAttempts: z.number().int().positive(),
          /** When the first lookup went unanswered. */
          since: isoDateTimeSchema,
        })
        .nullable()
        .optional(),
    })
    .optional(),
  /** Feature 055 — this Organization's custom-field values. */
  customFieldValues: customFieldValuesSchema.optional(),
  /**
   * `specs/192-organization-merge/` FR-051, FR-052 — on an archived loser, the
   * survivor it was merged into, when and by which merge; `null` otherwise.
   * Only the detail ever answers an archived Organization.
   */
  mergedIntoOrganizationId: uuidSchema.nullable().optional(),
  mergedAt: isoDateTimeSchema.nullable().optional(),
  mergeId: uuidSchema.nullable().optional(),
  extensions: ExtensionAttributesSchema.optional(),
  /**
   * `specs/188-policy-points/` FR-040, FR-044 — on the list, for a
   * `pending_verification` Organization: the latest applied moderation
   * evaluation, its reasons labelled in the reader's language; `null` when none
   * was recorded ("No automatic evaluation"). Absent on every other status and
   * on every other read.
   */
  moderation: organizationModerationSummarySchema.nullable().optional(),
});
export type AdminOrganization = z.infer<typeof adminOrganizationSchema>;

// --- Hierarchy (feature 056) ------------------------------------------------

/**
 * A single node in an organization subtree / ancestor chain. `depth` is the
 * node's absolute depth in the tree (root = 0). Returned pre-order (subtree) or
 * nearest-first (ancestors).
 */
export const organizationTreeNodeSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  parentId: uuidSchema.nullable(),
  depth: z.number().int().nonnegative(),
  status: organizationStatusSchema,
});
export type OrganizationTreeNode = z.infer<typeof organizationTreeNodeSchema>;

/**
 * An Organization above the one asked about that the caller does not reach: its
 * name, and nothing else. No id, because every address of it answers 404.
 */
export const organizationOutOfReachSchema = z.strictObject({
  name: z.string(),
  outOfReach: z.literal(true),
});
export type OrganizationOutOfReach = z.infer<typeof organizationOutOfReachSchema>;

/** A tree node as the subtree and ancestors answers give it to one caller. */
export const organizationReachedNodeSchema = organizationTreeNodeSchema.extend({
  /**
   * Present when the node has a parent the caller does not reach: `parentId` is
   * then `null` although the node is no root. The ancestors answer names it.
   */
  parentOutOfReach: z.literal(true).optional(),
});
export type OrganizationReachedNode = z.infer<typeof organizationReachedNodeSchema>;

/**
 * A node of `organizationDetailsPort.listTree` (`specs/199-quote-request-parties/`
 * contracts/admin-api.md §11): a tree node with the Organization's company tax ID
 * (`organizationCompanyTaxId`; `null` for a personal Organization or none recorded).
 */
export const organizationTreeListNodeSchema = organizationTreeNodeSchema.extend({
  taxId: z.string().nullable(),
});
export type OrganizationTreeListNode = z.infer<typeof organizationTreeListNodeSchema>;

/**
 * `GET /admin/organizations/:id/subtree` — descendants (incl. self) the caller
 * reaches, pre-order. One below a branch out of reach hangs from its nearest
 * listed ancestor: `parentId` names that one, `depth` is one more than its. The
 * first item is the Organization asked about; when the caller does not reach its
 * parent it carries `parentOutOfReach` and no `parentId`.
 */
export const organizationSubtreeResponseSchema = z.object({
  items: z.array(organizationReachedNodeSchema),
});
export type OrganizationSubtreeResponse = z.infer<typeof organizationSubtreeResponseSchema>;

/**
 * `GET /admin/organizations/:id/ancestors` — ancestor chain, nearest-first. One
 * the caller does not reach keeps its place in the chain by its name alone.
 */
export const organizationAncestorsResponseSchema = z.object({
  items: z.array(z.union([organizationReachedNodeSchema, organizationOutOfReachSchema])),
});
export type OrganizationAncestorsResponse = z.infer<typeof organizationAncestorsResponseSchema>;

/**
 * `POST /admin/organizations/:id/parent` — assign / move / detach parent.
 * `parentId = null` makes `:id` a root. Path maintenance + cycle/depth checks
 * are guaranteed server-side (this is the only writable path for `parentId`).
 */
export const assignOrganizationParentRequestSchema = z.object({
  parentId: uuidSchema.nullable(),
});
export type AssignOrganizationParentRequest = z.infer<
  typeof assignOrganizationParentRequestSchema
>;

/**
 * `PUT /admin/organizations/:id/credit-inheritance-mode` — platform-admin only.
 * `mode = null` ⇒ fall back to the Settings global default.
 */
export const setCreditInheritanceModeRequestSchema = z.object({
  mode: creditInheritanceModeSchema.nullable(),
});
export type SetCreditInheritanceModeRequest = z.infer<
  typeof setCreditInheritanceModeRequestSchema
>;

export const customerAccountSchema = z.object({
  id: uuidSchema,
  organizationId: uuidSchema,
  email: z.string().email(),
  firstName: z.string(),
  lastName: z.string(),
  /**
   * The member's role (`specs/170-organization-roles/`, FR-008, FR-056); it
   * replaced the legacy two-value `role`, removed by WP-12 (FR-073).
   */
  organizationRole: organizationRoleRefSchema,
  /** The member's effective organization permissions, sorted (FR-056). */
  permissions: z.array(z.string()),
  emailVerifiedAt: isoDateTimeSchema.nullable(),
  twoFactorEnabled: z.boolean(),
  /**
   * Issue #652 (D-292) — the account's e-mail language, `null` while unknown
   * (see `CustomerAccountRecord.preferredLanguage`). Answered by
   * `GET /api/v1/me`; the registration and sign-in answers do not carry it.
   */
  preferredLanguage: z.string().nullable().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type CustomerAccount = z.infer<typeof customerAccountSchema>;

export const addressSchema = z.object({
  id: uuidSchema,
  organizationId: uuidSchema,
  kind: addressKindSchema,
  recipientName: z.string(),
  street: z.string(),
  city: z.string(),
  postalCode: z.string(),
  country: z.string().length(2),
  phone: z.string().nullable().optional(),
  isDefault: z.boolean(),
});
export type Address = z.infer<typeof addressSchema>;

// --- Requests --------------------------------------------------------------

/**
 * `specs/177-tax-id-scope/` — the one normalisation a tax ID gets before it is
 * stored or looked up: whitespace and dashes stripped, upper-cased. It is the
 * admin boundary's rule (`organizations`' `schemas/organization.ts`), published
 * so the lookups (`OrganizationDetailsPort.findByTaxId`) and the conversion body
 * apply exactly the same one. Pure, so it is a function and not a port.
 */
export function normalizeTaxId(input: string): string {
  return input.replace(/[\s-]+/g, '').toUpperCase();
}

/** A tax ID as an operator types it, normalised, then held to the stored length (8–32). */
const normalizedTaxIdSchema = z.string().transform(normalizeTaxId).pipe(z.string().min(8).max(32));

export const registerOrganizationRequestSchema = z.object({
  organization: z.object({
    name: z.string().min(1).max(255),
    // `specs/177-tax-id-scope/` — normalised, then held to the stored length,
    // so `--------` is refused instead of storing an empty tax ID.
    taxId: normalizedTaxIdSchema,
    registeredAddress: z.object({
      street: z.string().min(1).max(255),
      city: z.string().min(1).max(120),
      postalCode: z.string().min(1).max(20),
      country: z.string().length(2),
    }),
    vatStatus: vatStatusSchema.optional(),
    /**
     * Feature 175 — the Organization's custom-field values (entity type
     * `organization`). On registration they are validated as BUYER input on
     * the `organization.register` surface; on the admin create, which derives
     * from this member (`AdminOrganizationCreateBodySchema`), with the
     * administrator's rules — the two routes never share a validator (FR-023).
     */
    customFieldValues: customFieldValuesSchema.optional(),
  }),
  firstUser: z.object({
    email: z.string().email(),
    password: z.string().min(12).max(256),
    firstName: z.string().min(1).max(120),
    lastName: z.string().min(1).max(120),
    /**
     * Feature 175 — the registering person's custom-field values (entity type
     * `customer`), validated as buyer input on `organization.register`.
     */
    customFieldValues: customFieldValuesSchema.optional(),
  }),
  acceptedTermsVersion: z.string(),
  /**
   * Feature 173 — the reference a registry lookup answered
   * (`organization-registry-lookup.ts`). Top-level, not inside `organization`:
   * `AdminOrganizationCreateBodySchema` is derived from that member and the
   * admin create must not accept it. The snapshot is read from the platform's
   * own store by this id, never from the client (FR-019).
   */
  registryLookupId: registryLookupIdSchema.optional(),
  /**
   * `specs/191-membership-join-requests/` — the registrant's note to the
   * deciders, stored only when the registration becomes a join request on an
   * existing tax ID; ignored otherwise.
   */
  joinRequestNote: z.string().trim().max(500).optional(),
});
export type RegisterOrganizationRequest = z.infer<typeof registerOrganizationRequestSchema>;

export const emailVerificationRequestSchema = z.object({
  token: z.string().min(10),
});

export const passwordResetRequestSchema = z.object({
  email: z.string().email(),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().min(10),
  newPassword: z.string().min(12).max(256),
});

export const customerLoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

/**
 * Outcome of the anonymous-cart → customer-cart merge that runs inside the
 * customer-login flow (feature 037-cart-merge-on-login).
 *
 * Internal shape — split between two `noop_*` variants so the audit /
 * observability paths can distinguish "anon cart was empty" from "no anon
 * cart was supplied". The HTTP-facing shape collapses both into a single
 * `'noop'`; see `cartMergeOutcomePublicSchema` below.
 */
export const cartMergeOutcomeSchema = z.object({
  /**
   * `skipped_permission` (owner ruling PR-12, `specs/170-organization-roles/`):
   * the member's role lacks `carts.create`, so sign-in did not merge the guest
   * basket. The HTTP narrowing reports it as `'noop'`.
   */
  outcome: z.enum(['adopted', 'merged', 'noop_empty', 'noop_no_anon', 'skipped_permission']),
  movedLineCount: z.number().int().min(0),
  summedLineCount: z.number().int().min(0),
  destinationCartId: uuidSchema,
});
export type CartMergeOutcome = z.infer<typeof cartMergeOutcomeSchema>;

/**
 * Public (HTTP) narrowing of `cartMergeOutcomeSchema`. The storefront only
 * needs three buckets to decide whether to surface the merge-confirmation
 * toast (`adopted | merged → toast`, `noop → silent`) and the destination
 * cart id for the next cart read.
 */
export const cartMergeOutcomePublicSchema = z.object({
  outcome: z.enum(['adopted', 'merged', 'noop']),
  destinationCartId: uuidSchema,
});
export type CartMergeOutcomePublic = z.infer<typeof cartMergeOutcomePublicSchema>;

/**
 * Customer login response. The `cartMerge` field is populated when the
 * login carries an anonymous-cart cookie; `null` when no anon cookie was
 * supplied; `outcome: 'noop'` when the cookie was supplied but had no
 * observable effect (no anon cart, or the anon cart was empty).
 *
 * @deprecated It declares no `status`, names only part of the account and
 * refuses the two second-step answers (issue #599). Use
 * {@link customerSignInResponseSchema}; this export stays until the next
 * breaking-change release.
 */
export const customerLoginResponseSchema = z.object({
  data: z.object({
    customerAccount: z.object({
      id: uuidSchema,
      email: z.string().email(),
      organizationId: uuidSchema.nullable(),
      /** The member's role (FR-056); it replaced the legacy `role` (FR-073). */
      organizationRole: organizationRoleRefSchema,
      /** The member's effective organization permissions, sorted (FR-056). */
      permissions: z.array(z.string()),
      twoFactorEnabled: z.boolean(),
    }),
    cartMerge: cartMergeOutcomePublicSchema.nullable().optional(),
  }),
});
/** @deprecated Use {@link CustomerSignInResponse} (issue #599). */
export type CustomerLoginResponse = z.infer<typeof customerLoginResponseSchema>;

/**
 * Issue #368 — what a completed customer sign-in does beyond issuing the
 * session: the anonymous basket (`b2b_cart_anon`) is merged into the
 * customer's and the anonymous comparison (`compare_token`) is adopted. Each is
 * a {@link CustomerSignInStep} its own module registers.
 *
 * `organizations` owns the step and runs it from its password sign-in; a route
 * that establishes the session itself — `mfa`'s second-step verify, its
 * enforced-enrolment completion and its federated sign-in exchange (issues
 * #1188, #1279) — calls it through {@link CustomerSignInCompletionPort} once the
 * session cookie is set.
 */
export interface CustomerSignInCompletionInput {
  customerAccountId: string;
  /** The sign-in request's cookies, as `@fastify/cookie` parsed them. */
  cookies: Readonly<Record<string, string | undefined>>;
  /**
   * Issue #1188 — the sales channel the sign-in belongs to, where the route
   * knows it better than its request does: the federated sign-in exchange
   * (issue #1279) passes the channel its transaction was started on, which it
   * has already required the request to be asked on. Only the anonymous
   * basket of that store is merged (`specs/154-sales-channel-access/`
   * contracts/basket-attribution.md §3). Absent or `null`: the request's
   * resolved channel, as for every other sign-in.
   */
  salesChannelId?: string | null;
  /**
   * Where a failed step is reported. The step is best-effort — a failed merge
   * never breaks the sign-in (feature 037 FR-007/FR-008) — so a failure is
   * logged here and answered as "nothing merged".
   */
  log: { error(details: object, message: string): void };
}

export interface CustomerSignInCompletion {
  /**
   * The merge as the storefront reads it; `null` when no basket was carried or the merge failed. A route
   * answers it as `basketMerge`.
   */
  basketMerge: CartMergeOutcomePublic | null;
  /**
   * Always `null` since issue #3096. A storefront of 0.116.0 or older that
   * is told `adopted` or `merged` here deletes a cookie while it renders, and answers errors until that
   * cookie expires. Such a storefront does not know `basketMerge`, so its buyer gets the merged basket
   * without the message, whichever side is upgraded first.
   *
   * @deprecated since 0.117.0; use `basketMerge` instead.
   */
  cartMerge: CartMergeOutcomePublic | null;
  /**
   * Whether the response should clear `b2b_cart_anon`: the basket it pointed at
   * was consumed or empty. A failure, no basket, and a skipped merge keep it.
   */
  clearAnonymousCartCookie: boolean;
}

/**
 * Container name: `customerSignInCompletionPort`. Owner: `organizations`.
 *
 * Reached with `lazyPort<CustomerSignInCompletionPort>(ctx, 'customerSignInCompletionPort')`
 * and never captured into a singleton (issue #368). `complete` does not throw
 * for a failed merge: it logs the failure and answers "nothing merged".
 * Consumers: `mfa`'s second-step verify and enforced-enrolment completion
 * (#368) and its federated sign-in exchange (#1188, #1279), and `customers`' private
 * registration, which signs the new customer in (#3096).
 */
export interface CustomerSignInCompletionPort {
  complete(input: CustomerSignInCompletionInput): Promise<CustomerSignInCompletion>;
}

/** Which account is asked to prove its e-mail address, and where the message comes from. */
export interface CustomerEmailVerificationRequest {
  readonly customerAccountId: string;
  /** The channel the message goes out on, and whose shop its link opens; `null`: the account's Organization's own. */
  readonly salesChannelId: string | null;
  /** The language of the message and of the page its link opens; `null`: the one the account prefers. */
  readonly language: string | null;
}

/**
 * Container name: `customerEmailVerificationPort`. Owner: `organizations`.
 *
 * Asks an account to prove its e-mail address (issue #3174): queues the message
 * whose link stamps the account's `emailVerifiedAt`. It is sent to the address
 * the account has when the job runs, and to nobody when the account is gone,
 * blocked or verified by then. Call it after the write it follows has
 * committed. Resolves once the request is queued; a rejection means that it is
 * not, and a caller logs it rather than failing its own answer. Not limited:
 * a route that lets a person ask counts first.
 *
 * Consumer: `customers`' private registration.
 */
export interface CustomerEmailVerificationPort {
  request(input: CustomerEmailVerificationRequest): Promise<void>;
}

/** What a {@link CustomerSignInStep} is told about the sign-in that has just completed. */
export interface CustomerSignInStepInput {
  readonly customerAccountId: string;
  /** `null` for an account without an organization. */
  readonly organizationId: string | null;
  /** The sign-in request's cookies: a step reads the one its own module set. */
  readonly cookies: Readonly<Record<string, string | undefined>>;
  /** The channel the sign-in belongs to, when its request does not say; `null`: the request's own. */
  readonly salesChannelId: string | null;
}

export interface CustomerSignInStepResult {
  /** The guest basket's merge. Only the module that owns baskets answers it. */
  readonly cartMerge?: CartMergeOutcome;
}

/**
 * One thing a module does when a customer has signed in (issue #3096): `carts` merges the guest basket,
 * `comparisons` takes the guest comparison over.
 */
export interface CustomerSignInStep {
  /** `<contributorModuleId>.<snake_case>`, unique. */
  readonly code: string;
  readonly contributorModuleId: string;
  run(input: CustomerSignInStepInput): Promise<CustomerSignInStepResult | void>;
}

/**
 * Container name: `customerSignInStepRegistry`. Owner: `organizations`.
 *
 * Register each step from a contribution `ctx.onBoot` hook, without a presence probe: whether the
 * contributor is present is asked at every sign-in. Steps run one after another, by code. A step is
 * best-effort: one that throws is logged and stops neither the sign-in nor the other steps.
 */
export interface CustomerSignInStepRegistryPort {
  register(step: CustomerSignInStep): void;
}

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string().min(12).max(256),
});

export const createAddressRequestSchema = z.object({
  kind: addressKindSchema,
  recipientName: z.string().min(1).max(160),
  street: z.string().min(1).max(255),
  city: z.string().min(1).max(120),
  postalCode: z.string().min(1).max(20),
  country: z.string().length(2),
  phone: z.string().max(32).optional(),
  isDefault: z.boolean().optional(),
});
export type CreateAddressRequest = z.infer<typeof createAddressRequestSchema>;

export const updateAddressRequestSchema = createAddressRequestSchema.partial().extend({
  /** `null` removes the phone number. */
  phone: z.string().max(32).nullable().optional(),
});
export type UpdateAddressRequest = z.infer<typeof updateAddressRequestSchema>;

/**
 * Platform admin — `PATCH /admin/organizations/:id/addresses/:addressId`. An address keeps its
 * kind, so `kind` is refused rather than ignored.
 */
export const adminUpdateAddressRequestSchema = updateAddressRequestSchema
  .omit({ kind: true })
  .extend({
    /** The `updatedAt` the address was read at; `409 VERSION_CONFLICT` when it was changed since. */
    expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type AdminUpdateAddressRequest = z.infer<typeof adminUpdateAddressRequestSchema>;

/** One address of `/admin/organizations/:id/addresses`. */
export interface AdminOrganizationAddress {
  id: string;
  organizationId: string;
  kind: z.infer<typeof addressKindSchema>;
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string | null;
  isDefault: boolean;
  updatedAt: string;
}

/**
 * The account details an invitee supplies. The body of
 * `POST /api/v1/organizations/invitations/:token/accept`, the path form kept for
 * a storefront not yet upgraded; {@link acceptInvitationByTokenRequestSchema} is
 * the body of the form that carries the token in the body.
 */
export const acceptInvitationRequestSchema = z.object({
  password: z.string().min(12),
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
});

/**
 * `POST /api/v1/organizations/invitations/accept` — the invitation's token
 * travels in the body beside the account details, so it never appears in a URL
 * a request log or a proxy records.
 */
export const acceptInvitationByTokenRequestSchema = acceptInvitationRequestSchema.extend({
  token: z.string().min(1).max(256),
});
export type AcceptInvitationByTokenRequest = z.infer<typeof acceptInvitationByTokenRequestSchema>;

/**
 * Issue #3411 — `POST /api/v1/organizations/invitations/inspect`: whether an invitation link can
 * still be redeemed, asked before the invitation page shows its form. The token travels in the body,
 * as on `accept`.
 */
export const inspectInvitationRequestSchema = z.object({
  token: z.string().min(1).max(256),
});
export type InspectInvitationRequest = z.infer<typeof inspectInvitationRequestSchema>;

/**
 * `usable` and nothing else: `false` alike for a used, expired, revoked or unknown token, so the
 * answer tells nothing that submitting the form would not. An object, so it can gain fields.
 */
export const inspectInvitationResponseSchema = z.object({
  data: z.object({ usable: z.boolean() }),
});
export type InspectInvitationResponse = z.infer<typeof inspectInvitationResponseSchema>;

/**
 * Issue #1468 (SALES-01, DEC-07) — the refusal of `status` on the admin PATCH. Moderation is the
 * one writer of an organization's status: only it checks the state machine, stamps
 * `approvedAt` / `blockedAt` / `blockedReason`, emits `organization.status_changed.v1` and sends
 * the customer e-mail.
 */
export const ADMIN_PATCH_ORGANIZATION_STATUS_REFUSAL =
  'Organization status cannot be set here; use approve, reject, block or unblock ' +
  '(POST /api/v1/admin/organizations/:id/approve|reject|block|unblock).';

/** Platform admin — PATCH `/admin/organizations/:id` */
export const adminPatchOrganizationRequestSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  vatStatus: vatStatusSchema.optional(),
  /**
   * Refused, not silently stripped (issue #1468): a strip would answer `200` to an integrator
   * who believes they blocked an organization. The body is refused as a whole, so nothing else
   * it carries is written either.
   */
  status: z.never({ error: ADMIN_PATCH_ORGANIZATION_STATUS_REFUSAL }).optional(),
  /** Feature 038 (US4) — additional emails CC'd on this org's order confirmations. */
  orderConfirmationEmails: z.array(z.string()).optional(),
  /**
   * Organization-level fulfilment-strategy override. `null` clears the
   * override (inherit channel setting → platform default). `defined_order`
   * pairs with `fulfilmentStrategyWarehouseOrder` (ordered warehouse ids).
   */
  fulfilmentStrategy: fulfilmentStrategySchema.nullable().optional(),
  fulfilmentStrategyWarehouseOrder: z.array(uuidSchema).nullable().optional(),
  /** Feature 055 — custom-field values for this organization (validated on write). */
  customFieldValues: customFieldValuesSchema.optional(),
  expectedUpdatedAt: z.string().optional(),
  /**
   * `specs/193-admin-form-extensions/` FR-013 — the slot fields' values of the
   * modules hooked on `organization.admin_patch`, per module id, forwarded to
   * the Command unchanged. A key no present hook module claims is refused
   * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
   */
  extensions: EntityExtensionsInputSchema.optional(),
});

/** Platform admin — POST `/admin/organizations/:id/recover-admin-access` */
export const adminRecoverOrgAccessRequestSchema = z.object({
  promoteCustomerAccountId: uuidSchema,
});

/**
 * Feature 056 (T032) — Platform admin — PATCH member roll-up capability.
 * When enabled, this customer login sees/acts across its organization's subtree.
 */
export const adminSetMemberRollupRequestSchema = z.object({
  subtreeRollupEnabled: z.boolean(),
  expectedUpdatedAt: z.string().optional(),
});
export type AdminSetMemberRollupRequest = z.infer<typeof adminSetMemberRollupRequestSchema>;

/** Platform admin — PATCH `/admin/organizations/:id/members/:customerAccountId` (profile) */
export const adminPatchMemberProfileRequestSchema = z
  .object({
    firstName: z.string().min(1).max(120).optional(),
    lastName: z.string().min(1).max(120).optional(),
    email: z.string().email().optional(),
    expectedUpdatedAt: z.string().optional(),
    /**
     * `specs/193-admin-form-extensions/` FR-013 — the slot values of the
     * modules hooked on `customer_account.update_profile`, per module id,
     * forwarded to the Command unchanged. A key no present hook module claims
     * is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
     */
    extensions: EntityExtensionsInputSchema.optional(),
  })
  .refine((b) => b.firstName !== undefined || b.lastName !== undefined || b.email !== undefined, {
    message: 'At least one of firstName, lastName, email is required',
  });

// --- Responses (convenience) ------------------------------------------------

/**
 * The registration reply: `202 { outcome: 'registration_received' }`, one body
 * for every tax ID. Whether the company was registered, a request to join an
 * existing one was created, or the tax ID already belongs to a business account
 * the registrant cannot join is told to the submitted address by e-mail, never
 * in the reply — so the reply names no Organization and no account. Strict, so
 * a key added to it is a decision here rather than an accident.
 */
export const registerOrganizationResponseSchema = z
  .object({
    outcome: z.literal('registration_received'),
  })
  .strict();
export type RegisterOrganizationResponse = z.infer<typeof registerOrganizationResponseSchema>;

/**
 * The signed-in buyer's Organization as `GET /api/v1/me` answers it (issue
 * #599): the published Organization plus the keys that reply has always
 * carried.
 */
export const customerMeOrganizationSchema = organizationSchema.extend({
  /** Feature 051 — always answered here; the storefront gates its organization screens on it. */
  isPersonal: z.boolean(),
  legalName: z.string().nullable(),
  /** The optimistic-concurrency token the Organization's own writes check. */
  version: z.number().int().nonnegative(),
  /** Feature 026 — `status === 'active'`, so the storefront need not re-implement the rule. */
  canTransact: z.boolean(),
  /**
   * Feature 026 — a customer-safe explanation of the current status, in the
   * response language; `null` while the Organization is `active`.
   */
  moderationMessage: z.string().nullable(),
});
export type CustomerMeOrganization = z.infer<typeof customerMeOrganizationSchema>;

/**
 * `GET /api/v1/me` — the signed-in buyer (issue #599). `organization` is `null`
 * when the session resolves no Organization; `impersonation` is set while an
 * administrator impersonates the buyer.
 */
export const customerMeResponseSchema = z.object({
  data: z.object({
    customerAccount: customerAccountSchema.extend({
      /** Issue #652 (D-292) — always answered here; `null` while unknown. */
      preferredLanguage: z.string().nullable(),
    }),
    organization: customerMeOrganizationSchema.nullable(),
    impersonation: z.object({ impersonatorAdminUserId: uuidSchema }).nullable(),
  }),
});
export type CustomerMeResponse = z.infer<typeof customerMeResponseSchema>;

/**
 * `POST /api/v1/auth/customer/login` — the first sign-in step (issue #599).
 * Only `authenticated` sets the session cookie and names the account;
 * `basketMerge` is present when the request carried a guest basket the merge
 * acted on. The other two arms hand the client the opaque ticket its second
 * step takes.
 */
export const customerSignInResponseSchema = z.object({
  data: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('authenticated'),
      customerAccount: customerAccountSchema,
      basketMerge: cartMergeOutcomePublicSchema.optional(),
      /** No longer answered (issue #3096). @deprecated since 0.117.0; use `basketMerge` instead. */
      cartMerge: cartMergeOutcomePublicSchema.optional(),
    }),
    z.object({ status: z.literal('mfaRequired'), challengeId: z.string().min(1) }),
    z.object({ status: z.literal('mfaSetupRequired'), setupTicket: z.string().min(1) }),
  ]),
});
export type CustomerSignInResponse = z.infer<typeof customerSignInResponseSchema>;

// --- Admin organization replies (issue #599) --------------------------------

/**
 * `GET /api/v1/admin/organizations?page=&pageSize=` — the paging the admin list
 * screen asks for (issue #1473). `pageSize` falls back to `limit`, so a caller
 * that names neither — the pickers — keeps its one `limit`-sized first page.
 */
export const adminOrganizationListPageQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).optional(),
});
export type AdminOrganizationListPageQuery = z.infer<typeof adminOrganizationListPageQuerySchema>;

/**
 * `GET /api/v1/admin/organizations` — one page of Organizations. `meta` is the
 * offset page and the total across every page, in the shape the Customers list
 * answers with (issue #1473); `pagination` stays for its existing readers, and
 * its `hasMore` now says whether a later page exists. Its `cursor` is always
 * `null`: this list pages by offset.
 */
export const adminOrganizationListResponseSchema = z.object({
  data: z.array(adminOrganizationSchema),
  meta: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
  pagination: paginationSchema,
});
export type AdminOrganizationListResponse = z.infer<typeof adminOrganizationListResponseSchema>;

/**
 * A member as the operator's screens show it: the detail's member roster and
 * the answer of every admin member write (profile, roll-up, role, block,
 * unblock). The role is `organizationRole` (`specs/170-organization-roles/`
 * FR-008, FR-073); an operator view carries no effective permissions.
 */
export const adminOrganizationMemberSchema = z.object({
  id: uuidSchema,
  email: z.string().email(),
  firstName: z.string(),
  lastName: z.string(),
  /** Feature 056 — this login sees and acts across its Organization's subtree. */
  subtreeRollupEnabled: z.boolean(),
  emailVerifiedAt: isoDateTimeSchema.nullable(),
  twoFactorEnabled: z.boolean(),
  lastLoginAt: isoDateTimeSchema.nullable(),
  organizationRole: organizationRoleRefSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AdminOrganizationMember = z.infer<typeof adminOrganizationMemberSchema>;

/**
 * `GET /api/v1/admin/organizations/:id` — the Organization, its active members,
 * and its two predefined roles, so the member role select can offer
 * Administrator and Member to an operator who may assign roles but not read the
 * role list (`specs/170-organization-roles/contracts/operator-api.md` §5).
 */
export const adminOrganizationDetailSchema = adminOrganizationSchema.extend({
  members: z.array(adminOrganizationMemberSchema),
  predefinedRoles: z.array(organizationRoleRefSchema),
});
export type AdminOrganizationDetail = z.infer<typeof adminOrganizationDetailSchema>;

// --- Buyer member and invitation replies (issue #599) -----------------------

/**
 * A member as the buyer's roster shows it — `GET /api/v1/organizations/mine/members`
 * and `PATCH …/mine/members/:id/role`. A session view (`customerAccountSchema`)
 * adds the member's effective permissions; a roster row does not.
 */
export const organizationMemberSchema = z.object({
  id: uuidSchema,
  organizationId: uuidSchema,
  email: z.string().email(),
  firstName: z.string(),
  lastName: z.string(),
  organizationRole: organizationRoleRefSchema,
  emailVerifiedAt: isoDateTimeSchema.nullable(),
  twoFactorEnabled: z.boolean(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type OrganizationMember = z.infer<typeof organizationMemberSchema>;

export const organizationMemberListResponseSchema = z.object({
  data: z.array(organizationMemberSchema),
  /**
   * `specs/191-membership-join-requests/` (`storefront-api.md` §3) — the
   * caller's company's pending join requests routed to its administrators, so
   * the members screen can show its *Join requests* tab without a second call.
   * Absent from a server without join requests.
   */
  pendingJoinRequestCount: z.number().int().nonnegative().optional(),
});
export type OrganizationMemberListResponse = z.infer<typeof organizationMemberListResponseSchema>;

/** A pending invitation — `GET /api/v1/organizations/mine/invitations`. */
export const organizationInvitationSchema = z.object({
  id: uuidSchema,
  organizationId: uuidSchema,
  email: z.string().email(),
  /** The role the invitee will hold (FR-008, FR-073). */
  organizationRole: organizationRoleRefSchema,
  invitedByCustomerAccountId: uuidSchema.nullable(),
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export type OrganizationInvitation = z.infer<typeof organizationInvitationSchema>;

export const organizationInvitationListResponseSchema = z.object({ data: z.array(organizationInvitationSchema) });
export type OrganizationInvitationListResponse = z.infer<typeof organizationInvitationListResponseSchema>;

/** `POST /api/v1/organizations/mine/invitations` — 201. */
export const inviteMemberResponseSchema = z.object({
  data: z.object({ invitationId: uuidSchema, expiresAt: isoDateTimeSchema }),
});
export type InviteMemberResponse = z.infer<typeof inviteMemberResponseSchema>;

/** `POST /api/v1/organizations/invitations/accept` (and its path form) — the account the invitation created, as a session view. */
export const acceptInvitationResponseSchema = z.object({
  data: z.object({ customerAccount: customerAccountSchema }),
});
export type AcceptInvitationResponse = z.infer<typeof acceptInvitationResponseSchema>;

// --- Organization picker (feature 091, P2) ----------------------------------

/**
 * One row of the admin Organization picker.
 *
 * A **projection**, not the `GET /api/v1/admin/organizations` envelope: the
 * picker renders a label, a status pill and nothing else, and it commits the
 * `id`. `version` rides along because a caller that picks an Organization in
 * order to write to it needs the optimistic-concurrency token it already had.
 *
 * Published because `@endora-commerce/admin-kit` builds this request itself
 * (feature 091's P2 — the picker moved into the kit and rebuilt its call from
 * the published `apiClient`), so the shape crosses a package boundary and
 * Principle II puts it here. Before P2 it was declared in
 * `admin/src/modules/organizations/api/organizations-picker-client.ts`, where a
 * kit component could only reach it by importing a module's admin code.
 *
 * The status is `organizationStatusSchema` and not a picker-local enum: the four
 * members the picker filters on are exactly that schema's, so a second name
 * would be two spellings of one set with nothing keeping them equal.
 */
export const organizationPickerListItemSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  legalName: z.string().nullable(),
  status: organizationStatusSchema,
  countryCode: z.string().nullable().optional(),
  salesRepAdminUserIds: z.array(uuidSchema).optional(),
  memberCount: z.number().int().nonnegative().optional(),
  version: z.number().int().nonnegative(),
});
export type OrganizationPickerListItem = z.infer<typeof organizationPickerListItemSchema>;

/** One page of picker rows. `nextCursor` is `null` on the last page. */
export const organizationPickerPageSchema = z.object({
  items: z.array(organizationPickerListItemSchema),
  nextCursor: z.string().nullable(),
});
export type OrganizationPickerPage = z.infer<typeof organizationPickerPageSchema>;

// --- Sales-rep ↔ organization assignment (feature 008) ---------------------

export const salesRepAssignmentSchema = z.object({
  id: uuidSchema,
  organizationId: uuidSchema,
  adminUserId: uuidSchema,
  displayName: z.string(),
  email: z.string().email(),
  assignedAt: isoDateTimeSchema,
  assignedByAdminUserId: uuidSchema.nullable(),
});
export type SalesRepAssignment = z.infer<typeof salesRepAssignmentSchema>;

export const assignSalesRepRequestSchema = z.object({
  adminUserId: uuidSchema,
});
export type AssignSalesRepRequest = z.infer<typeof assignSalesRepRequestSchema>;

export const salesRepOrganizationSchema = z.object({
  organizationId: uuidSchema,
  name: z.string(),
  openRfqCount: z.number().int().nonnegative(),
  assignedAt: isoDateTimeSchema,
});
export type SalesRepOrganization = z.infer<typeof salesRepOrganizationSchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `organizations` publishes to the eleven modules that
// read it (feature 075, Phase P). Plain TypeScript, not Zod: these describe
// in-process calls, not an API boundary.
// ---------------------------------------------------------------------------

/** `gus_pl` — feature 173: the GUS REGON registry, written by a registration-time lookup. */
export type VatValidationProvider = 'vies' | 'mf_pl' | 'format_only' | 'gus_pl';

export type VatValidationOutcome = 'validated' | 'failed' | 'deferred' | 'unverified';

/** The JSONB snapshot the organisation's registered address is stored as. */
export interface OrganizationRegisteredAddress {
  street: string;
  city: string;
  postalCode: string;
  country: string;
}

/**
 * An organisation as it crosses a module boundary — a plain shape, never the
 * ORM entity (FR-011). `nameSearch` is absent: it is a derived column the
 * entity hooks maintain, "never read or written by callers directly", and
 * publishing it would invite exactly that.
 */
export interface OrganizationRecord {
  id: string;
  name: string;
  legalName: string | null;
  /**
   * `null` for a personal (B2C) organization (`specs/177-tax-id-scope/`,
   * FR-004): it used to carry a 32-hex placeholder derived from its account id.
   * Print it through {@link organizationCompanyTaxId}.
   */
  taxId: string | null;
  status: OrganizationStatus;
  vatStatus: VatStatus;
  isPersonal: boolean;
  customerGroupId: string | null;
  registeredAddress: OrganizationRegisteredAddress;
  orderConfirmationEmails: string[];
  vatValidatedAt: Date | null;
  vatValidationProvider: VatValidationProvider | null;
  vatValidationOutcome: VatValidationOutcome | null;
  blockedReason: string | null;
  blockedAt: Date | null;
  rejectedReason: string | null;
  rejectedAt: Date | null;
  approvedAt: Date | null;
  approvedByAdminUserId: string | null;
  fulfilmentStrategy: FulfilmentStrategy | null;
  fulfilmentStrategyWarehouseOrder: string[] | null;
  parentId: string | null;
  /** Materialised ancestor chain `'/<rootId>/…/<thisId>/'`. */
  path: string;
  creditInheritanceMode: CreditInheritanceMode | null;
  customFieldValues: Record<string, unknown>;
  /** Optimistic-lock token. Pass it back on a versioned write. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  /**
   * When `organization.convert_to_company` turned this personal organization
   * into a company (`specs/177-tax-id-scope/`, FR-039); `null` for one that was
   * never converted. Set once, never cleared — `returns` reads it to keep a
   * consumer's withdrawal right for orders placed before it (FR-040).
   */
  convertedToCompanyAt: Date | null;
  /**
   * `specs/192-organization-merge/` (FR-051, FR-052) — set on an archived
   * loser by the merge's finalize: the survivor it was merged into, when and by
   * which merge. An archived loser is always soft-deleted too. Optional so a
   * record built before the merge existed still type-checks; the owner always
   * sets the three, `null` for an Organization that was never merged.
   */
  mergedIntoOrganizationId?: string | null;
  mergedAt?: Date | null;
  mergeId?: string | null;
}

// --- Tax-ID scope (specs/177-tax-id-scope/) ----------------------------------

/**
 * Where the same tax ID may appear twice (`contracts/tax-id-scope.md` §1):
 * `global` — nowhere, every tax ID belongs to one organization (the default of
 * every installation); `per-tree-root` — only inside one organization tree, so
 * a head office and its branches may share it. Enforced by the database and
 * changed only by the audited `organization.tax_id_scope.set` Command.
 */
export const taxIdScopeSchema = z.enum(['global', 'per-tree-root']);
export type TaxIdScope = z.infer<typeof taxIdScopeSchema>;

/** `PUT /api/v1/admin/organizations/tax-id-scope` — the scope to switch to. */
export const adminTaxIdScopeSetBodySchema = z.object({ scope: taxIdScopeSchema });
export type AdminTaxIdScopeSetBody = z.infer<typeof adminTaxIdScopeSetBodySchema>;

/**
 * `GET` / `PUT /api/v1/admin/organizations/tax-id-scope` — the installation's
 * scope, who set it last, how many tax IDs are on more than one organization,
 * and whether the database enforcement agrees with the stored scope
 * (`mismatch` only after a hand edit; re-applying the scope repairs it).
 */
export const adminTaxIdScopeResponseSchema = z.object({
  data: z.object({
    scope: taxIdScopeSchema,
    updatedAt: isoDateTimeSchema,
    updatedByAdminUserId: uuidSchema.nullable(),
    sharedTaxIdCount: z.number().int().nonnegative(),
    enforcement: z.enum(['consistent', 'mismatch']),
  }),
});
export type AdminTaxIdScopeResponse = z.infer<typeof adminTaxIdScopeResponseSchema>;

/**
 * What {@link OrganizationDetailsPort.resolveByTaxId} answers. `one` carries the
 * tree's root (all matches share it in both scopes); `ambiguous` — matches in
 * more than one tree — is unreachable in `global` and `per-tree-root` alike and
 * is typed for a later scope, so a caller handles it today.
 */
export type TaxIdResolution =
  | { kind: 'none' }
  | { kind: 'one'; organization: OrganizationRecord }
  | { kind: 'ambiguous'; organizations: OrganizationRecord[] };

// --- Personal → company conversion (specs/177-tax-id-scope/) -----------------

/**
 * `POST /api/v1/admin/organizations/:id/convert-to-company`
 * (`contracts/convert-to-company.md` §2). The tax ID is normalised exactly as
 * the admin boundary normalises it. `validateTaxId` is the route's own switch
 * — a VAT validation after the conversion commits — and is not part of the
 * Command's input.
 */
export const adminOrganizationConvertToCompanyBodySchema = z.object({
  name: z.string().trim().min(1).max(255),
  legalName: z.string().trim().min(1).max(255).optional(),
  taxId: normalizedTaxIdSchema,
  registeredAddress: z.object({
    street: z.string().min(1).max(255),
    city: z.string().min(1).max(120),
    postalCode: z.string().min(1).max(20),
    country: z.string().length(2),
  }),
  vatStatus: vatStatusSchema.default('vat_payer'),
  validateTaxId: z.boolean().default(false),
});
export type AdminOrganizationConvertToCompanyBody = z.infer<
  typeof adminOrganizationConvertToCompanyBodySchema
>;
export type OrganizationConvertToCompanyInput = Omit<
  AdminOrganizationConvertToCompanyBody,
  'validateTaxId'
>;

/**
 * Container name: `organizationCommandPort`. Owner: `organizations`
 * (`specs/186-aggregate-ports/`, D-293, issue #1821; the conversion and the
 * tax-ID correction since `specs/177-tax-id-scope/`).
 *
 * The Organization aggregate's write port: each method runs one audited
 * Command, the one the admin route for the same operation runs, with the
 * ambient actor — an administrator inside an admin request (or under
 * `withSystemScopeActingFor`), the `system` actor under `withSystemScope` in a
 * worker. **No permission is checked** — the caller is the gate; never resolve
 * it for a customer-facing route. Call it after your own commit: each call is a
 * transaction of its own.
 *
 * What the route does beside its write happens here too: the moderation
 * notices (sent by this module's subscriber of `organization.status_changed.v1`,
 * after the commit, best effort), the role cache a conversion drops. The
 * admin route's own gates are not here: the platform-administrator-only rule
 * for parentage, the credit mode and sales representatives (D-260), and the
 * sales-representative reach of every `/:id` route, are the caller's.
 *
 * **Inputs and refusals are the admin route's**, as the platform's `HttpError`
 * with its `code`: `422 VALIDATION_FAILED` for an input outside the route's
 * limits, `404 NOT_FOUND` for an unknown, soft-deleted or malformed id, and
 * each method's own below. The one difference is an unknown sales channel, on
 * `create` and `setSalesChannels`: `422 UNKNOWN_SALES_CHANNEL` where the admin
 * routes answer `VALIDATION_FAILED` (research R-16.5), the code the removed
 * `organizationWritePort.create` always answered, with the same message and
 * `details` paths.
 *
 * **Options** ({@link AggregateCommandOptions}): `expectedVersion` is honoured
 * by `update`, the four moderation methods, `setRestrictions` and
 * `patchRestriction` — the operations whose admin route checks a version — and
 * a row that has moved on is refused `409 VERSION_CONFLICT` with
 * `currentVersion`; absent, they write over the version they read, the status
 * guard still applying. Every other method ignores it. `source` is recorded as
 * the audit entry's `callerSource`, beside the actor; a code outside
 * `aggregateCommandSourceSchema` is refused `422 VALIDATION_FAILED` before
 * anything is read or written. `extensions` reaches the command hooks of the
 * action (`organization.create`, `organization.set_custom_field_values`,
 * `organization.convert_to_company`, `organization.tax_id.change` are
 * hookable); a key no present hook module claims is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 *
 * **Not offered, deliberately**: members, invitations and roles (their own
 * aggregates; moving an account is `membershipPort`); the tax-ID scope (a
 * platform setting, not one Organization); VAT validation runs (not a write of
 * the aggregate); the admin edit `organization.admin_patch`, which writes the
 * columns and the custom-field bag in one Command — `update` covers the
 * columns and `setCustomFieldValues` the bag (research R-16.2).
 *
 * **Owner off:** `organizations` is the platform's one tenant concept and
 * declares itself non-deactivatable, so the gate cannot close in practice; it
 * is registered anyway, and closed it would answer 503 `MODULE_DISABLED`.
 */
export interface OrganizationCommandPort {
  /**
   * `organization.create` — the Command the admin create runs, the channels
   * bound in the same transaction, optionally as a branch under `parentId`.
   * Refusals: `409 ORGANIZATION_TAX_ID_EXISTS`, `422 ORGANIZATION_TAX_ID_INVALID`, `422 UNKNOWN_SALES_CHANNEL`,
   * `409 DICTIONARY_ENTRY_NOT_FOUND` / `DICTIONARY_ENTRY_INACTIVE` (the
   * country), `422 CUSTOM_FIELD_VALUE_INVALID`, `404 NOT_FOUND` (the parent),
   * `422 ORGANIZATION_TREE_INVALID` (the depth bound). Ignores
   * `expectedVersion`.
   */
  create(input: OrganizationWriteCreateInput, options?: OrganizationCommandPortOptions): Promise<OrganizationRecord>;
  /**
   * `organization.update` — identity and contact fields; an absent key is left
   * as it is. A patch that changes nothing writes and records nothing.
   * Refusals: `409 VERSION_CONFLICT`, `409 DICTIONARY_ENTRY_*` (a changed
   * country), `409 ORGANIZATION_WRITE_CONTENDED`.
   */
  update(
    id: string,
    patch: OrganizationWriteUpdatePatch,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * Places the Organization in the tree, as `POST …/:id/parent` does:
   * `organization.set_parent` for a first parent or `parentId: null` (detach
   * to a root), `organization.move` for a new parent of a branch. Refusals:
   * `404 NOT_FOUND` (the Organization or the parent), `ORGANIZATION_TREE_INVALID`
   * (a cycle or the depth bound; `409` with `details.code`
   * `tax_id_shared_across_trees` for a tax ID the move would split across two
   * trees). Ignores `expectedVersion`.
   */
  setParent(
    id: string,
    input: { readonly parentId: string | null },
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * `organization.approved` — `pending_verification` → `active`; stamps the
   * ambient administrator (none under the `system` actor). The customer's
   * approval notice follows the commit. Refusals:
   * `422 ORGANIZATION_STATUS_INVALID`, `409 VERSION_CONFLICT`.
   */
  approve(id: string, options?: OrganizationCommandPortOptions): Promise<OrganizationRecord>;
  /**
   * `organization.rejected` — `pending_verification` → `rejected`. `reason` is
   * required, 1–2000 characters (`422 VALIDATION_FAILED` otherwise), stored on
   * the row and sent in the customer's notice, never in the audit entry. The
   * notice follows the commit unless `notifyCustomerEmail` is `false` (default
   * `true`). Refusals: `422 ORGANIZATION_STATUS_INVALID`, `409 VERSION_CONFLICT`.
   */
  reject(
    id: string,
    input: OrganizationRejectInput,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * `organization.blocked` — `active` → `blocked`, with an optional reason (at
   * most 2000 characters). No notice. Refusals: `422 ORGANIZATION_STATUS_INVALID`,
   * `409 VERSION_CONFLICT`.
   */
  block(id: string, input: OrganizationBlockInput, options?: OrganizationCommandPortOptions): Promise<OrganizationRecord>;
  /**
   * `organization.unblocked` — `blocked` → `active`. No notice. Refusals:
   * `422 ORGANIZATION_STATUS_INVALID`, `409 VERSION_CONFLICT`.
   */
  unblock(id: string, options?: OrganizationCommandPortOptions): Promise<OrganizationRecord>;
  /**
   * `organization.delete` — the soft delete. Refusals:
   * `409 ORGANIZATION_HAS_CHILDREN` while the Organization has live children.
   * Ignores `expectedVersion`.
   */
  delete(id: string, options?: OrganizationCommandPortOptions): Promise<void>;
  /**
   * `organization.set_custom_field_values` — the caller's `merge` over the
   * current bag, inside one Command; the owner does not validate (call
   * `CustomFieldValuePort.validateAndMerge` inside it), and a refusal `merge`
   * throws propagates unchanged and writes nothing. The entry names the keys
   * that changed, never their values. Ignores `expectedVersion`.
   */
  setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * Runs `organization.convert_to_company` as one Command with the ambient
   * actor (an administrator inside an admin request; the system under
   * `withSystemScope` in a worker). For admin routes and server code — an ERP
   * import — and never for a customer-facing route. No VAT validation: trigger
   * one after it resolves if you need it. Refusals: `404 NOT_FOUND`,
   * `409 ORGANIZATION_CONVERSION_REFUSED`, `409 ORGANIZATION_TAX_ID_EXISTS`, `422 ORGANIZATION_TAX_ID_INVALID`,
   * and whatever a command hook on the action vetoes with. `options.extensions`
   * reaches those hooks (issue #1057). Ignores `expectedVersion`.
   */
  convertToCompany(
    organizationId: string,
    input: OrganizationConvertToCompanyInput,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * Issue #1040 — runs `organization.tax_id.change` as one Command with the
   * ambient actor: corrects a live company organization's tax ID in place (same
   * id, members, roles and orders). The value is normalised and checked in the
   * active tax-ID scope inside the write; the organization's VAT validation is
   * reset to unverified. The same value after normalisation changes nothing and
   * is not audited, unless a command hook on the action noted a write of its
   * own; `options.extensions` reaches those hooks (issue #1057). No VAT validation runs: trigger one after it resolves if you
   * need it. Refusals: `404 NOT_FOUND`, `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED`
   * (`not_company` | `deleted`), `409 ORGANIZATION_TAX_ID_EXISTS`, `422 ORGANIZATION_TAX_ID_INVALID` (a new value only),
   * `409 ORGANIZATION_WRITE_CONTENDED`. Ignores `expectedVersion`.
   */
  changeTaxId(
    organizationId: string,
    input: OrganizationChangeTaxIdInput,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * `organization.sales_channels.set` — replaces the sales channels the
   * Organization's members may sign in and shop on, as
   * `PUT …/:id/sales-channels` does, and answers the Organization. At least
   * one distinct channel id (`422 VALIDATION_FAILED` otherwise); an inactive
   * channel may be assigned. The kernel's membership writer records one
   * `sales_channel.membership.changed` entry per membership added or removed,
   * in the same transaction as this method's own entry (the ids before and
   * after); the Organization's access cache is dropped after the commit and
   * `sales_channels.membership_changed` emitted per membership. The set the
   * Organization already has changes, records and emits nothing. Refusals:
   * `404 NOT_FOUND`, `422 UNKNOWN_SALES_CHANNEL` (with `details` naming
   * `salesChannelIds.<index>`). Ignores `expectedVersion`.
   */
  setSalesChannels(
    id: string,
    input: OrganizationSalesChannelsUpdateBody,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * `organization.allow_lists_replace` — replaces all three allow-lists
   * (payment methods, delivery methods, warehouses; an empty list means the
   * platform defaults apply) and answers them, sorted, with the Organization's
   * new `version`. Refusals: `409 VERSION_CONFLICT`.
   */
  setRestrictions(
    id: string,
    input: OrganizationAllowListsReplace,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRestrictions>;
  /**
   * `organization.allow_list_patch` — adds and removes ids on one allow-list,
   * as the three `PATCH …/restrictions/*` routes do, and answers all three.
   * Refusals: `409 VERSION_CONFLICT`.
   */
  patchRestriction(
    id: string,
    kind: OrganizationAllowListKind,
    patch: OrganizationAllowListPatch,
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRestrictions>;
  /**
   * `organization.set_credit_mode` — the credit-inheritance mode; `null` falls
   * back to the platform default. Ignores `expectedVersion`.
   */
  setCreditInheritanceMode(
    id: string,
    input: { readonly mode: CreditInheritanceMode | null },
    options?: OrganizationCommandPortOptions,
  ): Promise<OrganizationRecord>;
  /**
   * `organization.sales_rep_assign` — assigns the administrator as a sales
   * representative of the Organization. An existing assignment is left as it
   * is and records nothing. Refusals: `404 NOT_FOUND` (the Organization or the
   * administrator), `422 ORGANIZATION_PERSONAL`. Ignores `expectedVersion`.
   */
  assignSalesRep(
    id: string,
    input: { readonly adminUserId: string },
    options?: OrganizationCommandPortOptions,
  ): Promise<void>;
  /**
   * `organization.sales_rep_unassign` — removes the assignment. Refusals:
   * `404 NOT_FOUND` when there is no such assignment, as the admin route
   * answers. Ignores `expectedVersion`.
   */
  unassignSalesRep(
    id: string,
    input: { readonly adminUserId: string },
    options?: OrganizationCommandPortOptions,
  ): Promise<void>;
}

/**
 * What a server-side caller may hand any {@link OrganizationCommandPort}
 * method besides its input: {@link AggregateCommandOptions} (issue #1057 for
 * `extensions`; `specs/186-aggregate-ports/` for `expectedVersion` and
 * `source`). No HTTP body carries `extensions` — that field is spec 178's.
 */
export type OrganizationCommandPortOptions = AggregateCommandOptions;

/** {@link OrganizationCommandPort.reject}'s input — the admin body without its version. */
export interface OrganizationRejectInput {
  /** Required, 1–2000 characters. */
  readonly reason: string;
  /** Whether the customer's rejection notice is sent; default `true`. */
  readonly notifyCustomerEmail?: boolean;
}

/** {@link OrganizationCommandPort.block}'s input — the admin body without its version. */
export interface OrganizationBlockInput {
  /** At most 2000 characters; absent or `null` blocks without one. */
  readonly reason?: string | null;
}

/** {@link OrganizationCommandPort.setRestrictions}'s input — the admin body without its version. */
export interface OrganizationAllowListsReplace {
  readonly paymentMethodIds: readonly string[];
  readonly deliveryMethodIds: readonly string[];
  readonly warehouseIds: readonly string[];
}

/** {@link OrganizationCommandPort.patchRestriction}'s input — the admin body without its version. */
export interface OrganizationAllowListPatch {
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
}

/** An Organization's three allow-lists, sorted, and its `version` after the write. */
export interface OrganizationRestrictions {
  readonly organizationId: string;
  readonly paymentMethodIds: string[];
  readonly deliveryMethodIds: string[];
  readonly warehouseIds: string[];
  readonly version: number;
}

// --- Tax-ID correction (issue #1040, follow-up to specs/177-tax-id-scope/) ----

/**
 * `POST /api/v1/admin/organizations/:id/change-tax-id`. The tax ID is
 * normalised exactly as the admin boundary normalises it on creation.
 * `validateTaxId` is the route's own switch — a VAT validation after the change
 * commits, whose failure never undoes it — and is not part of the Command's
 * input.
 */
export const adminOrganizationChangeTaxIdBodySchema = z.object({
  taxId: normalizedTaxIdSchema,
  validateTaxId: z.boolean().default(false),
});
export type AdminOrganizationChangeTaxIdBody = z.infer<typeof adminOrganizationChangeTaxIdBodySchema>;
export type OrganizationChangeTaxIdInput = Omit<AdminOrganizationChangeTaxIdBody, 'validateTaxId'>;

/**
 * `organization.tax_id_changed.v1` — emitted once, after the change commits,
 * never on rollback and never for a same-value no-op. Carries neither the old
 * nor the new tax ID (the precedent of
 * {@link OrganizationConvertedToCompanyEvent}): a tax ID is personal data for a
 * sole trader, and a subscriber that needs the current value reads it through
 * {@link OrganizationDetailsPort}.
 */
export interface OrganizationTaxIdChangedEvent {
  eventId: string;
  /** ISO-8601. */
  occurredAt: string;
  organizationId: string;
  /** ISO-8601 — when the change committed its write. */
  changedAt: string;
}

/**
 * `organization.converted_to_company.v1` — emitted once, after the conversion
 * commits, never on rollback (FR-039). Carries no name and no tax ID: a
 * subscriber has the id and {@link OrganizationDetailsPort}.
 */
export interface OrganizationConvertedToCompanyEvent {
  eventId: string;
  /** ISO-8601. */
  occurredAt: string;
  organizationId: string;
  /** ISO-8601 — the organization's `convertedToCompanyAt`. */
  convertedAt: string;
}

/**
 * Container name: `organizationDetailsPort`. Owner: `organizations`.
 *
 * The union of what eleven modules measurably ask for when they read the
 * organisation row itself: 24 of the 47 inbound sites are `em.findOne` /
 * `em.find` on the entity, and between them they touch nearly every column.
 *
 * **Why this is a second port and not a wider `OrganizationSnapshot`.** The
 * kernel's `OrganizationReadPort` (`src/kernel/ports/organizations.ts`) is the
 * *tenancy projection* — `{ id, status }` plus the two questions Principle XI
 * asks — and D-55 settled it at what its callers use. `organizationTaxProfilePort`
 * already declined to widen it, in those words, for the same reason: a tax
 * profile is one consumer's question. So is a name picker, and so is a
 * fulfilment override. Widening the snapshot to carry them would make the
 * kernel declare a domain record.
 *
 * The name search is here rather than in each caller because it is not a
 * `LIKE` on `name`: the column that answers it is the diacritic-folded
 * `nameSearch`, and two of the three existing callers query `name` instead —
 * so "a search for lodz finds Łódź" holds in one of them and not in the others.
 *
 * When `organizations` is off every method fails closed. The module is the
 * platform's one tenant concept, so in practice the gate cannot close; it is
 * registered anyway, because an exception carved into the port machinery costs
 * more than the predicate does.
 */
export interface OrganizationDetailsPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`; absent or
   * empty, the answer is exactly what it was without the parameter. The same
   * holds for {@link findByIds}, {@link searchByName} and {@link findByTaxId}.
   */
  findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrganizationRecord> | null>;
  findByIds(
    ids: readonly string[],
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrganizationRecord>[]>;
  /** How many of these ids exist — the `count === ids.length` existence check. */
  countByIds(ids: readonly string[]): Promise<number>;
  /**
   * Diacritic-insensitive name search over `nameSearch`, ordered by name.
   * An empty `query` returns the first `limit` organisations. `liveOnly` leaves
   * out the deleted and the merged ones, before `limit` counts; without it both
   * are answered, because a historical record still has to resolve.
   */
  searchByName(
    query: string,
    limit: number,
    options?: { liveOnly?: boolean } & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrganizationRecord>[]>;
  /** The same search, ids only — for the order list's organisation filter. */
  searchIdsByName(query: string): Promise<string[]>;
  /**
   * `specs/177-tax-id-scope/` (FR-023) — every live organization holding this
   * tax ID: the tree's root first, then by depth, creation time and id. The
   * input is normalised with {@link normalizeTaxId}; an input with nothing left
   * answers `[]`. Soft-deleted rows are excluded unless `includeDeleted`.
   * In `global` there is at most one; in `per-tree-root` a head office and its
   * branches. Never matches a personal organization, which has no tax ID.
   */
  findByTaxId(
    taxId: string,
    options?: { includeDeleted?: boolean } & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrganizationRecord>[]>;
  /**
   * The single organization a tax ID resolves to — the root of the tree that
   * holds it (the live root, else the oldest live match), `none` when no live
   * organization holds it. See {@link TaxIdResolution} for `ambiguous`.
   */
  resolveByTaxId(taxId: string): Promise<TaxIdResolution>;
  /**
   * `specs/192-organization-merge/` (FR-002) — what merging `loserId` into
   * `survivorId` would do: every refusal (the host's, the participants' and
   * the completeness twin's), per present participant the rows that would
   * follow, the conflicts and warnings, and the values that differ. Writes
   * nothing and reserves nothing. **No reach is checked** — the caller is the
   * gate, as for every method here; an admin route applies the reach rule to
   * both ids before calling.
   */
  previewMerge(survivorId: string, input: { readonly loserId: string }): Promise<OrganizationMergePreview>;
  /**
   * The survivor's id when `id` was merged into it, else `id` itself. One hop
   * by construction: an archived loser can never be merged again (FR-052).
   */
  resolveMerged(id: string): Promise<string>;
  /** One Organization merge with its steps, or `null`. No reach is checked. */
  getMerge(mergeId: string): Promise<OrganizationMergeRecord | null>;
  /**
   * `specs/199-quote-request-parties/` (contracts/admin-api.md §11) — the tree rooted at
   * `rootId`, pre-order, root included: id, parentId, name, depth, status and the company tax
   * ID. Deleted Organizations are left out. No reach is checked — the caller filters (the quote
   * requests branch search, research R-12). Bounded by the tree depth limit and capped at
   * `limit` (default 500). An unknown `rootId` answers `[]`.
   */
  listTree(rootId: string, opts?: { limit?: number }): Promise<readonly OrganizationTreeListNode[]>;
}

/** What {@link OrganizationCommandPort.create} writes — the admin create's fields, plus the legal name. */
export interface OrganizationWriteCreateInput {
  name: string;
  legalName?: string | null;
  /** Normalised with {@link normalizeTaxId} and stored in that form, as on every creation path. */
  taxId: string;
  /** Defaults to `vat_payer`, as on every other creation path. */
  vatStatus?: VatStatus;
  registeredAddress: OrganizationRegisteredAddress;
  /** The stores its members may shop on, bound in the creating transaction. */
  salesChannelIds: readonly [string, ...string[]];
  /** The statuses an operator may create an Organization in. */
  status: 'active' | 'pending_verification';
  /**
   * Create it as a branch under this live Organization, in the same Command.
   * In the `per-tree-root` tax-ID scope a branch may carry the tax ID its tree
   * already holds. No permission is checked: the caller is the gate.
   */
  parentId?: string;
  /** Custom-field values, validated with the administrator's rules, as the admin create does. */
  customFieldValues?: Record<string, unknown>;
}

/**
 * The identity and contact fields {@link OrganizationCommandPort.update} may
 * change; an absent key is left as it is. The tax ID is not among them: a
 * correction is `OrganizationCommandPort.changeTaxId`.
 */
export interface OrganizationWriteUpdatePatch {
  name?: string;
  /** `null` clears it. */
  legalName?: string | null;
  vatStatus?: VatStatus;
  /** Replaces the whole address. */
  registeredAddress?: OrganizationRegisteredAddress;
  /** Replaces the whole list. */
  orderConfirmationEmails?: string[];
}

/**
 * The tax id a reader may print or hand out for an Organization: a company's,
 * never a personal (B2C) Organization's. A personal Organization stores no tax
 * id at all since `specs/177-tax-id-scope/` (it carried an internal 32-hex
 * placeholder derived from the account id until then, issue #767), and the flag
 * is still honoured for a payload written before that. `null` — not an empty
 * string — when there is nothing to show, so every renderer drops its tax-id
 * line rather than printing a label with no value.
 *
 * Published as a **function, not a port**, for the reason
 * {@link normalizeOrganizationName} is: it is pure over its argument. Every
 * module that prints an {@link OrganizationRecord}'s tax id asks it — the quote
 * request document, the admin order and quote request panels, the price-book
 * and push audience pickers, and the storefront's checkout — so the rule has
 * one home.
 */
export function organizationCompanyTaxId(organization: {
  /** Absent reads as a company, as a session payload without the flag does. */
  readonly isPersonal?: boolean | undefined;
  readonly taxId: string | null;
}): string | null {
  if (organization.isPersonal) return null;
  const taxId = organization.taxId?.trim() ?? '';
  return taxId === '' ? null : taxId;
}

/**
 * Diacritic-insensitive normalisation for the organisation's `name_search`
 * column and for any query string matched against it.
 *
 * The character fold itself is `foldDiacritics` in `text-normalization.ts`,
 * shared with `admin/` and reachable from `storefront/` (issue #240): it strips
 * every Unicode combining mark through NFD decomposition and then maps the
 * handful of precomposed Latin letters NFD does not decompose (notably Polish
 * `ł`/`Ł`, Scandinavian `ø`/`Ø`, Croatian `đ`/`Đ`, Icelandic `ð`/`Ð`,
 * `þ`/`Þ`, German `ß`, ligatures `æ` and `œ`). What is specific to an
 * organisation name is the whitespace policy below, and only that: a name typed
 * with a double space must match one stored with a single one.
 *
 * Published as a **function, not a port** (FR-013): it is pure over its
 * argument, so switching `organizations` off does not change the answer, and a
 * gated port answering 503 to "fold these diacritics" would be a bug. The
 * entity's `@BeforeCreate` / `@BeforeUpdate` hooks and `orders`' list filter
 * both call it, and they must agree or the filter silently stops matching.
 *
 * That agreement is why the fold is characterised rather than merely tested:
 * `backend/test/unit/organizations/name-search-fold-characterisation.test.ts`
 * pins the output for every input this function can meet, because a change here
 * re-folds nothing already written to `name_search` and reports no error when
 * the two stop agreeing.
 *
 * Node natives only (Principle IV).
 */
export function normalizeOrganizationName(input: string): string {
  return foldDiacritics(input).replace(/\s+/g, ' ').trim();
}

/**
 * Thrown when the organisation a read names does not exist. The kernel's
 * `OrganizationReadPort` has documented it as `assertCanTransact`'s failure
 * mode since D-32 while the class itself lived in a module, which is the gap
 * this publication closes.
 */
export class OrganizationNotFoundError extends Error {
  constructor(readonly organizationId: string) {
    super(`Organization ${organizationId} not found.`);
    this.name = 'OrganizationNotFoundError';
  }
}

/**
 * Thrown when a write is attempted for an organisation whose status forbids
 * transacting. Four modules — `carts`, `orders`, `quote_requests` and the
 * external order intake — catch it by class to turn it into a 409 envelope,
 * which is why it is published here rather than being a port: an error is a
 * shape, and `DictionaryReferenceError` in `dictionary.ts` set the precedent.
 */
export class OrganizationCannotTransactError extends Error {
  constructor(
    readonly organizationId: string,
    readonly status: Exclude<OrganizationStatus, 'active'>,
  ) {
    super(`Organization ${organizationId} cannot transact in status '${status}'.`);
    this.name = 'OrganizationCannotTransactError';
  }
}

/** Where a subtree's credit limit is held, and under which mode. */
export interface OrganizationCreditOwner {
  /** Nearest ancestor-or-self holding a `CreditLimit` row, or null when none exists. */
  readonly ownerOrgId: string | null;
  /** Effective mode: the owner's per-org column, else the Settings global default. */
  readonly mode: CreditInheritanceMode;
}

/**
 * Container name: `organizationInheritancePort`. Owner: `organizations`.
 *
 * `credit_limits` is the only consumer: it asks which organisation in the
 * hierarchy actually holds the limit that applies here.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `organizations` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrganizationInheritancePort {
  creditOwner(organizationId: string): Promise<OrganizationCreditOwner>;
}

/** The three allow-list kinds an organisation can restrict. */
export type OrganizationAllowListKind =
  | 'paymentMethodIds'
  | 'deliveryMethodIds'
  | 'warehouseIds';

/**
 * Container name: `organizationRestrictionPort`. Owner: `organizations`.
 *
 * `null` means "no restriction configured — everything is allowed", and it is
 * deliberately part of the return type rather than something a caller infers
 * from a thrown error. That is the worked example the composition checklist
 * cites for putting a degrade inside the owner's implementation: a consumer
 * that caught an exception here would turn a fail-closed edge into a
 * fail-open one.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `organizations` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrganizationRestrictionPort {
  allowedIdsFor(
    organizationId: string,
    kind: OrganizationAllowListKind,
  ): Promise<string[] | null>;
}

/**
 * A personal organisation as {@link PersonalOrganizationPort.provisionPersonalOrganization}
 * answers it: the record, and the id of its *Administrator* role — the role
 * its single member holds (`specs/170-organization-roles/`, owner ruling PR-3,
 * research R-34), which a caller moving the account there writes with it.
 */
export interface ProvisionedPersonalOrganizationRecord extends OrganizationRecord {
  administratorRoleId: string;
}

/**
 * Container name: `personalOrganizationPort`. Owner: `organizations`.
 *
 * Feature 051 — a B2C customer is backed by a single-member personal
 * organisation, so ordering, RFQ, credit and invoicing work and the tenant
 * guard isolates each individual as their own tenant. There is no
 * "no-organization" path (Principle XI), which is why this is idempotent
 * rather than a create.
 *
 * Takes the account **id**, not the account: the entity that used to cross
 * here is the shape feature 075 removes, and the second `EntityManager`
 * argument went with it — the one caller already flushes the account before
 * calling.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `organizations` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface PersonalOrganizationPort {
  ensureForCustomerAccount(customerAccountId: string): Promise<OrganizationRecord>;

  /**
   * D-178 — the organisation an account is moved **to** when an operator
   * detaches it from a company, and the one it would already be in had it never
   * joined one.
   *
   * It differs from {@link ensureForCustomerAccount} in exactly one way, and
   * the difference is the whole reason it exists: that method answers with the
   * account's *current* organisation when it has one, so an account inside a
   * company gets that company back. This one always answers with the account's
   * **own** personal organisation, provisioning it if it has never existed.
   *
   * It writes no membership. Binding the account is the caller's write on
   * `customer_accounts`' side of the boundary
   * (`CustomerAccountLifecycleWritePort.detachToPersonalOrganization`), because
   * the authority check and the "an organisation keeps an administrator" guard
   * that must precede it are `customers`' policy.
   *
   * Idempotent by the account link: the personal organisation records the
   * account it was provisioned for (`specs/177-tax-id-scope/`, FR-003), so a
   * second call re-finds the row rather than creating a second one. It has no
   * tax ID.
   */
  provisionPersonalOrganization(customerAccountId: string): Promise<ProvisionedPersonalOrganizationRecord>;

  /**
   * Feature 051, the other end of the same rule — the retention sweep's
   * cascade. Once the single member of a personal organisation has been
   * soft-deleted, the organisation is left with no live member and its name is
   * derived from that person's name, so it is scrubbed and soft-deleted too.
   *
   * **Convergent** (issue #800). The sweep calls this *before* it anonymises
   * the account, and calls it again on the next tick if anything after it
   * failed. It writes only what part of the scrub is still missing (the name,
   * the registered address, the legal name, the order-confirmation e-mails,
   * every custom field value, the block and rejection reasons (issue #843:
   * set to `null`, while the status and its dates stay), `deletedAt` — an
   * existing `deletedAt` is kept),
   * in one transaction with its audit row, and records nothing when nothing
   * was missing. The audit row names none of the erased data (issue #802).
   * It answers the organisation **whether or not it wrote anything**,
   * so a repeat call still tells the caller which saved addresses to clear.
   *
   * Answers `null`, and writes nothing, only where the cascade does not apply:
   * an org-less account, an organisation that is not personal, and one that
   * still has a live member. That is why it takes the **account** id rather
   * than the organisation's — the caller (`customers`' anonymisation sweep)
   * knows which customer it is scrubbing and must not be the one deciding
   * whether the organisation qualifies.
   */
  anonymizeIfOrphaned(customerAccountId: string): Promise<OrganizationRecord | null>;

  /**
   * Issue #923 — the ids of the personal organisations a scrub has reached
   * (they carry its name) that do not yet hold all of the **current** scrub:
   * one an earlier release scrubbed before the rule grew, or one a crash left
   * half-written. The retention sweep runs each one's anonymised member
   * through the cascade again, and {@link anonymizeIfOrphaned} writes what is
   * missing, so a field added to the scrub reaches every earlier subject on
   * the next run with no backfill.
   *
   * The selection is free of any retention cutoff: a subject already
   * anonymised is finished whatever the window reads today. It agrees field by
   * field with the owner's own "fully scrubbed" test, which stays the
   * in-transaction re-check; a live organisation that merely carries the name
   * may be listed, and is left alone because it still has a live member.
   *
   * Reads only the owner's rows; writes nothing. Unbounded, like
   * `CustomerAccountReadPort.listDueForAnonymization`: in steady
   * state it answers an empty list.
   */
  listIncompletelyScrubbed(): Promise<string[]>;

  /**
   * Whether {@link listIncompletelyScrubbed} would list anything — **yes or
   * no, and nothing else**. The retention sweep's scheduled tick asks it with
   * no tenant context, before it enters the system scope, beside
   * `CustomerAccountReadPort.hasDueForAnonymization`, so that a tick
   * with organisation-side residue to finish is not taken for an idle one. It
   * is the list's own row source; no id, row or count leaves it.
   */
  hasIncompletelyScrubbed(): Promise<boolean>;

  /**
   * Issue #1407 — may this account become a member of this organisation?
   * Resolves for a company organisation and refuses only a personal one that
   * is not the account's own: a personal organisation is permanently tied to
   * the person it was provisioned for (owner decision), so **any other**
   * customer is refused, even after that person is deleted or anonymised.
   *
   * "Its own" is the account link (`personalAccountId`,
   * `specs/177-tax-id-scope/` FR-003). A legacy personal organisation with no
   * link is refused while an active member other than this account exists.
   *
   * The refusal is `422 ORGANIZATION_PERSONAL`, token `assign_member`, with
   * `details.organizationId` and `organizationName`. An unknown id resolves:
   * whether the organisation exists is the caller's own check. Reads only;
   * writes nothing. A caller moving an account calls it inside its own
   * Command, before the write.
   */
  assertMembershipAllowed(organizationId: string, customerAccountId: string): Promise<void>;

  /**
   * Issue #2147 — is this the personal organisation that records this account
   * as its owner (`personalAccountId`)? `true` only then. `false` for a company,
   * an unknown id, any other account, and a legacy personal organisation that
   * records no owner — which therefore has no owner, even for its only member.
   *
   * Being let in by {@link assertMembershipAllowed} is not being the owner. The
   * membership move gives the owner, and only the owner, the personal
   * organisation's *Administrator* when the caller names no role. Reads only;
   * writes nothing.
   */
  isOwnPersonalOrganization(organizationId: string, customerAccountId: string): Promise<boolean>;
}

/** One sales-rep ↔ organisation assignment row. */
export interface SalesRepAssignmentRow {
  readonly id: string;
  readonly organizationId: string;
  readonly adminUserId: string;
  readonly assignedByAdminUserId?: string | null;
  readonly createdAt: Date;
}

/**
 * Container name: `organizationSalesRepScopePort`. Owner: `organizations`.
 *
 * The sales-rep assignment relation as other modules see it. `quote_requests`
 * scopes an admin's RFQ list with it; the admin surfaces read it to decide
 * whether a rep may see an organisation at all.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `organizations` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface SalesRepAssignmentPort {
  canSeeOrganization(adminUserId: string, organizationId: string): Promise<boolean>;
  listAssignedOrganizationIds(adminUserId: string): Promise<string[]>;
  listForOrganization(organizationId: string): Promise<SalesRepAssignmentRow[]>;
  /**
   * Issue #317 — every organization that carries at least one assignment row,
   * each once: the complement of the "unassigned" organizations, answered in
   * one read rather than one {@link listForOrganization} per organization.
   */
  listOrganizationIdsWithAssignments(): Promise<string[]>;
  assign(input: {
    organizationId: string;
    adminUserId: string;
    assignedByAdminUserId?: string | null;
  }): Promise<SalesRepAssignmentRow>;
  unassign(input: { organizationId: string; adminUserId: string }): Promise<boolean>;
}

/**
 * Which organizations an admin's requests may reach: every one, a named set, or
 * every one but a named set (issue #305).
 *
 * The platform turns it into the ambient tenant context, and the admin lists
 * read their scope from that context, so the two cannot disagree about one
 * admin.
 */
export type AdminTenantScope =
  | { readonly allowAll: true }
  | {
      readonly allowAll: false;
      readonly allowedOrganizationIds: string[];
      /**
       * Set when the admin's reach could not be established at all — the id
       * names no live administrator, or the administrator holds no role. The
       * scope then names **no** organization and carries the refusal, which the
       * tenant guard raises on the first tenant-scoped read of the request. It
       * can only turn an answer into a refusal, never widen one.
       */
      readonly unresolved?: Error;
    }
  | {
      /**
       * Issue #305 — a sales representative's reach, described by its
       * **complement**: every Organization except those governed by somebody
       * else. Under the reach rule a representative sees every Organization
       * nobody is assigned to (B2C personal organizations included, which can
       * never carry an assignment), so the reachable set grows with the
       * customer base while the excluded one is bounded by the B2B book.
       */
      readonly allowAll: false;
      readonly reach: 'excluding';
      /**
       * Issue #955 (architect ruling, Q2; owner ruling of 2026-11-10) — the excluded organizations as one
       * uncorrelated SELECT of a single non-null uuid column, read live in each
       * statement's own snapshot. Built by the owner from the authenticated
       * admin's identity and permissions only — never from request input. The
       * platform renders it on the filtered row's own organization column as
       * `col is not null and col not in (<sql>)`; no module reads it.
       */
      readonly excludedOrganizationsQuery: {
        readonly sql: string;
        readonly params: readonly (string | boolean)[];
      };
      /**
       * Issue #955 Phase 2 (owner ruling of 2026-11-10) — the lists, on demand:
       * the organizations governed by another representative, and the
       * representative's own assignments (roll-up expanded; ranking and "mine"
       * filters only, never a filter input). They replaced the
       * `excludedOrganizationIds` / `assignedOrganizationIds` fields, which made
       * every admin request compute them. The owner memoises the call once per
       * answered scope; a failure rejects, which refuses rather than widens.
       */
      readonly loadReach: () => Promise<{
        readonly excludedOrganizationIds: readonly string[];
        readonly assignedOrganizationIds: readonly string[];
      }>;
      readonly unresolved?: Error;
    };

/**
 * Container name: `adminTenantScopePort`. Owner: `organizations`.
 *
 * The tenant reach of an authenticated admin, derived from the role the admin
 * holds and never from request inputs (Principle XI). An admin whose role is
 * the sales-representative one answers the `excluding` reach (issue #305): every
 * Organization except those governed by another representative — the reach
 * rule of `SalesRepAssignmentPort.canSeeOrganization`, assigned, roll-up and
 * the unassigned fallback — and an admin holding any other role answers
 * `allowAll`. The `allowedOrganizationIds` member remains for the customer
 * roll-up and API keys, which name their set.
 *
 * **An admin with no role is refused, never widened.** An id that names no
 * live administrator, or an administrator holding no role, answers the empty
 * set with `unresolved` carrying a 403 `ADMIN_ROLE_REQUIRED`. Nothing answers
 * `allowAll` for want of a role.
 *
 * **Its consumer is the platform's request-scope hook**, which establishes the
 * ambient tenant context from the authenticated actor before any handler runs.
 * The rule is a module's — a role code over two modules' rows — so the platform
 * asks for the answer here rather than deciding it, and a composition that
 * registers no such port gives an admin **no** organization rather than all of
 * them.
 *
 * It takes the admin's id rather than a request because the question is about
 * an identity; reading the actor off the request is the caller's half.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError`, as every
 * gated port does, and so does a call made while `admin_users` or `admin_roles`
 * — which the implementation reads the role through — is absent. **The
 * platform's request-scope hook does not turn that into a 503 for the whole
 * request**: it gives the admin a context holding no organization and defers
 * the refusal to the first tenant-scoped read, which answers 503
 * `MODULE_DISABLED`. That is the confined end, so nothing widens, and routes
 * over global data keep answering — the module-presence projection among them,
 * which an operator needs exactly when a module is absent. Any other consumer
 * gets the throw at the call. Whether `organizations` has an off state at
 * all is its manifest's `activation` to say, not this line's: a module
 * declaring `nonDeactivatable` never enters one.
 */
export interface AdminTenantScopePort {
  resolveForAdmin(adminUserId: string): Promise<AdminTenantScope>;
  /**
   * {@link resolveForAdmin} for many administrators at once, in a fixed number
   * of reads: every id asked has an entry, the scope `resolveForAdmin` answers
   * for it. Not the request-scope hook's — a caller judging what **other**
   * administrators may see (who may be mentioned on a Project) asks it.
   *
   * Added for issue #461.
   */
  resolveForAdmins(adminUserIds: readonly string[]): Promise<Map<string, AdminTenantScope>>;
}

/** The address a VAT registry hands back when it recognises the tax id. */
export interface VatReturnedAddress {
  line1?: string | null;
  line2?: string | null;
  postalCode?: string | null;
  city?: string | null;
  countryCode?: string | null;
}

export interface VatValidationResult {
  outcome: VatValidationOutcome;
  legalName: string | null;
  address: VatReturnedAddress | null;
  errorKind: string | null;
}

/**
 * Container name: `vatValidatorPort`. Owner: `organizations`.
 *
 * Pluggable VAT-ID validator (feature 026 US7), published so `customers` can
 * name the shape without naming a file in `organizations`.
 *
 * **Owner off:** the seam fails closed — resolving the port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. That is
 * not the same thing as the `deferred` outcome below: `deferred` is the
 * *registry* being unreachable, which the caller may retry, while a refused
 * resolution says the platform is not offering the check at all.
 *
 * Every adapter MUST degrade safely: a transient network failure or a
 * provider-side 5xx returns `{ outcome: 'deferred', errorKind: … }` rather
 * than throwing. A clean "not registered" response returns
 * `{ outcome: 'failed', errorKind: 'not_found' }`. Only `validated` carries
 * the optional `legalName` + `address` payloads the auto-fill flow consumes.
 */
export interface VatValidator {
  readonly provider: VatValidationProvider;
  validate(input: {
    taxId: string;
    /** Optional country hint extracted upstream (VIES needs the country split). */
    countryCode?: string | undefined;
    /** How long to wait for the registry; absent, the adapter's own time (issue #1878). */
    timeoutMs?: number | undefined;
  }): Promise<VatValidationResult>;
}

/**
 * Container name: `organizationTaxProfilePort`. Owner: `organizations`.
 *
 * The Organization facts a VAT rate depends on (T143c).
 *
 * `country` is nullable because the caller's fallback is a business rule
 * (`'PL'`, in the Quote Requests resolver) and belongs where that rule is
 * written, not here — a port that invented a country would make an
 * unregistered address indistinguishable from a Polish one.
 *
 * Deliberately not a widening of the kernel's `OrganizationSnapshot`. That
 * shape is the tenancy projection every module reads; a tax profile is one
 * consumer's question, and D-55 settled the snapshot at what its callers
 * actually use.
 *
 * **Owner off:** the seam fails closed — resolving the port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. The Quote
 * Requests tax closure deliberately carries no `catch` (issue #84): quoting
 * 0 % on an operator's behalf is worse than failing.
 *
 * It is declared here rather than in `organizations`' own `./backend` because
 * a port's type argument is a contract type and never the provider's file
 * (composition checklist item 3). The production composition root resolves this
 * name, and `specs/110-instance-repository/` T118 moves that read into
 * `@endora-commerce/platform`, where naming a module is D-52/D-53's refusal.
 */
export interface OrganizationTaxProfilePort {
  taxProfileOf(organizationId: string): Promise<{
    vatStatus: 'vat_payer' | 'vat_exempt' | 'reverse_charge';
    country: string | null;
  } | null>;
}

/**
 * Container name: `organizationMailChannelPort`. Owner: `organizations`.
 *
 * The sales channel an e-mail to a customer is written on when no request names one
 * (issue #3206): the channel their Organization registered on, while it is still connected to it
 * and the channel is active; else the only active channel it is connected to; else the default one. It is the rule the
 * module's own e-mails follow (issue #3174).
 *
 * **Owner off:** the seam fails closed — the call answers 503 `MODULE_DISABLED`.
 */
export interface OrganizationMailChannelPort {
  mailChannelIdFor(organizationId: string): Promise<string>;
}

// --- Sales-channel assignment and admin creation (feature 154) ------------

/**
 * A set of sales-channel ids an Organization is assigned to: at least one (an
 * Organization with no channel may shop nowhere), at most 100, no repeats.
 */
const organizationSalesChannelIdsSchema = z
  .array(uuidSchema)
  .min(1)
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: 'Each sales channel may be listed once.',
  });

/**
 * `GET`/`PUT /api/v1/admin/organizations/:id/sales-channels` — the channels an
 * Organization's members may sign in and shop on
 * (`specs/154-sales-channel-access/contracts/admin-api-and-ui.md` §2).
 *
 * `options` is every channel the Organization may be assigned to, inactive ones
 * included and flagged, so the panel needs no `sales_channels:read`.
 */
export const OrganizationSalesChannelOptionSchema = SalesChannelOptionSchema.extend({
  systemDefault: z.boolean(),
  /**
   * Issue #2001 — the channel's default currency: what a quote request raised
   * on it is priced in (its lines are stamped with it at create), so *Create
   * quote request* can say its running total as money before anything is
   * saved. Optional only so a producer that predates the field stays valid;
   * the server always sends it.
   */
  defaultCurrency: z.string().optional(),
});
export type OrganizationSalesChannelOption = z.infer<typeof OrganizationSalesChannelOptionSchema>;

export const OrganizationSalesChannelsResponseSchema = z.object({
  data: z.object({
    organizationId: uuidSchema,
    assignedSalesChannelIds: z.array(uuidSchema),
    options: z.array(OrganizationSalesChannelOptionSchema),
  }),
});
export type OrganizationSalesChannelsResponse = z.infer<
  typeof OrganizationSalesChannelsResponseSchema
>;

/** `PUT /api/v1/admin/organizations/:id/sales-channels` — replaces the whole set. */
export const OrganizationSalesChannelsUpdateBodySchema = z.object({
  salesChannelIds: organizationSalesChannelIdsSchema,
});
export type OrganizationSalesChannelsUpdateBody = z.infer<
  typeof OrganizationSalesChannelsUpdateBodySchema
>;

/**
 * `POST /api/v1/admin/organizations` — an operator creates a customer
 * Organization and chooses its sales channels (§3). The organization fields are
 * self-registration's own, so the two creation paths cannot drift apart; the
 * status is one an operator may start from, and the channels are bound in the
 * creating transaction.
 */
export const AdminOrganizationCreateBodySchema = registerOrganizationRequestSchema.shape.organization
  .extend({
    status: z.enum(['active', 'pending_verification']).default('active'),
    salesChannelIds: organizationSalesChannelIdsSchema,
    /**
     * `specs/177-tax-id-scope/` (FR-018) — create the organization as a branch
     * under this parent, in the same Command, so that in `per-tree-root` it may
     * carry the head office's tax ID. Naming a parent requires an unscoped
     * platform administrator (D-260).
     */
    parentId: uuidSchema.optional(),
    /**
     * `specs/193-admin-form-extensions/` FR-013 — the slot fields' values of
     * the modules hooked on `organization.create`, per module id, forwarded to
     * the Command unchanged. A key no present hook module claims is refused
     * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Only the
     * admin create carries it: the storefront registration, whose
     * `organization` member this body derives from, does not.
     */
    extensions: EntityExtensionsInputSchema.optional(),
  });
export type AdminOrganizationCreateBody = z.infer<typeof AdminOrganizationCreateBodySchema>;
export type AdminOrganizationCreateRequest = z.input<typeof AdminOrganizationCreateBodySchema>;

/**
 * `GET /api/v1/admin/organizations/sales-channel-options` — what the *New
 * organization* form chooses from, before there is an Organization to ask about.
 */
export const OrganizationSalesChannelOptionsResponseSchema = z.object({
  data: z.array(OrganizationSalesChannelOptionSchema),
});
export type OrganizationSalesChannelOptionsResponse = z.infer<
  typeof OrganizationSalesChannelOptionsResponseSchema
>;

/**
 * Container name: `personalOrganizationCheckPort`. Owner: `organizations`.
 *
 * Issue #3915 — whether an Organization is one person's, on the caller's transaction and with its
 * row held (`for share`): a conversion to a company waits for the caller, or is seen by it. For an
 * erasure that depends on the answer. Reads only; `false` for an unknown id.
 *
 * `EM` is the caller's `EntityManager`; it throws outside a transaction.
 */
export interface PersonalOrganizationCheckPort<EM = unknown> {
  isPersonalWithin(em: EM, organizationId: string): Promise<boolean>;
}

/**
 * Container name: `personalOrganizationReadPort`. Owner: `organizations`.
 *
 * Whether the shop has a private customer at all (issue #905): the personal Organization of a
 * registered person. For what is shown to consumers only, such as the way to withdraw from a
 * contract, on a shop that no longer lets one register alone.
 *
 * The answer may be some minutes old. **Owner off:** the seam fails closed.
 */
export interface PersonalOrganizationReadPort {
  anyExists(): Promise<boolean>;
}

/** `GET /api/v1/organizations/mine/addresses` (issue #3744). */
export const myAddressListQuerySchema = z.object({ kind: openChoice(['delivery', 'billing']) });
export type MyAddressListQuery = z.infer<typeof myAddressListQuerySchema>;
