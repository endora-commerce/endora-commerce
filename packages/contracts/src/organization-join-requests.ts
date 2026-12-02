// `organizations`' join requests — `specs/191-membership-join-requests/`
// (issue #1832, ruling D-298): a registrant on an existing tax ID asks to join
// the company that holds it, and a company administrator or an operator
// decides. `contracts/join-requests.md` (Commands, port, errors),
// `storefront-api.md` and `admin-api.md` (the views and bodies),
// `registration-conflict-policy.md` (the policy schemas). The hookable refs are
// in `organization-hooks.ts`, beside the module's other writes.

import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { organizationRoleRefSchema } from './organization-roles.js';
import { organizationStatusSchema, taxIdScopeSchema } from './organizations.js';
import { definePolicyPoint } from './policy-points.js';

// --- codes ---------------------------------------------------------------------

export const ORGANIZATION_JOIN_REQUEST_STATES = [
  'awaiting_email_confirmation',
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'expired',
] as const;
export const organizationJoinRequestStateSchema = z.enum(ORGANIZATION_JOIN_REQUEST_STATES);
export type OrganizationJoinRequestState = z.infer<typeof organizationJoinRequestStateSchema>;

/** The states a request can still leave; an account holds at most one request in them (FR-080). */
export const ORGANIZATION_JOIN_REQUEST_OPEN_STATES = ['awaiting_email_confirmation', 'pending'] as const satisfies readonly OrganizationJoinRequestState[];

/** `registration`: the storefront registration made it; `port`: a server-side `requestToJoin`. */
export const organizationJoinRequestOriginSchema = z.enum(['registration', 'port']);
export type OrganizationJoinRequestOrigin = z.infer<typeof organizationJoinRequestOriginSchema>;

/** Who decides, captured once at `submit` (research R-12). */
export const organizationJoinRequestRoutingSchema = z.enum(['organization_administrators', 'operator']);
export type OrganizationJoinRequestRouting = z.infer<typeof organizationJoinRequestRoutingSchema>;

/** Why a request went to the operator; `null` when routed to the company. */
export const organizationJoinRequestOperatorReasonSchema = z.enum(['setting', 'no_active_administrator', 'target_not_active']);
export type OrganizationJoinRequestOperatorReason = z.infer<typeof organizationJoinRequestOperatorReasonSchema>;

export const organizationJoinRequestDecidedByKindSchema = z.enum(['organization_administrator', 'operator', 'registrant', 'system']);
export type OrganizationJoinRequestDecidedByKind = z.infer<typeof organizationJoinRequestDecidedByKindSchema>;

/** `details[0].issue` of `409 ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE` (`join-requests.md` §3). */
export const organizationJoinRequestNotApprovableIssueSchema = z.enum([
  'target_not_active',
  'placement_not_active',
  'account_unavailable',
  'account_moved',
]);
export type OrganizationJoinRequestNotApprovableIssue = z.infer<typeof organizationJoinRequestNotApprovableIssueSchema>;

/** The free texts' bounds (data-model §1 *Validation*). */
export const JOIN_REQUEST_NOTE_MAX = 500;
export const JOIN_REQUEST_REJECTION_REASON_MAX = 500;
export const JOIN_REQUEST_REQUESTED_NAME_MAX = 255;

// --- views ---------------------------------------------------------------------

/**
 * The whole request, for server-side callers (`OrganizationJoinRequestPort`).
 * The storefront and admin views below are narrower or wider projections.
 */
export const organizationJoinRequestViewSchema = z.object({
  id: uuidSchema,
  /** The target — the Organization asked to be joined; the request is its record. */
  organizationId: uuidSchema,
  customerAccountId: uuidSchema,
  state: organizationJoinRequestStateSchema,
  origin: organizationJoinRequestOriginSchema,
  routing: organizationJoinRequestRoutingSchema.nullable(),
  operatorReason: organizationJoinRequestOperatorReasonSchema.nullable(),
  requestedName: z.string().nullable(),
  note: z.string().nullable(),
  decidedAt: isoDateTimeSchema.nullable(),
  decidedByKind: organizationJoinRequestDecidedByKindSchema.nullable(),
  rejectionReason: z.string().nullable(),
  /** Approved only: the target or one of its branches the person was placed in (research R-27). */
  placementOrganizationId: uuidSchema.nullable(),
  /** Approved only: a role of the placement. */
  grantedOrganizationRoleId: uuidSchema.nullable(),
  submittedAt: isoDateTimeSchema.nullable(),
  expiresAt: isoDateTimeSchema,
  version: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
});
export type OrganizationJoinRequestView = z.infer<typeof organizationJoinRequestViewSchema>;

/**
 * The registrant's own request (`GET /api/v1/me/join-request`). Nothing names
 * the target or the placement (SC-006, FR-106): the tax ID and the name are
 * what the registrant typed.
 */
export const registrantJoinRequestViewSchema = z.object({
  id: uuidSchema,
  state: organizationJoinRequestStateSchema,
  requestedTaxId: z.string(),
  requestedName: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  decidedAt: isoDateTimeSchema.nullable(),
  /** Only when `state = rejected`. */
  rejectionReason: z.string().nullable(),
  version: z.number().int().positive(),
});
export type RegistrantJoinRequestView = z.infer<typeof registrantJoinRequestViewSchema>;

/**
 * Where an approved request placed the person. `organization` is `null` when
 * the placement is outside the viewer's reach: the list then says "approved
 * into a branch" without naming it.
 */
export const joinRequestPlacementViewSchema = z.object({
  isTarget: z.boolean(),
  organization: z.object({ id: uuidSchema, name: z.string() }).nullable(),
});
export type JoinRequestPlacementView = z.infer<typeof joinRequestPlacementViewSchema>;

/** A company administrator's view of a request routed to their company (`storefront-api.md` §3). */
export const companyJoinRequestViewSchema = z.object({
  id: uuidSchema,
  state: organizationJoinRequestStateSchema,
  registrant: z.object({
    customerAccountId: uuidSchema,
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
  }),
  requestedName: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  submittedAt: isoDateTimeSchema.nullable(),
  expiresAt: isoDateTimeSchema,
  decidedAt: isoDateTimeSchema.nullable(),
  decidedByKind: organizationJoinRequestDecidedByKindSchema.nullable(),
  /** Approved requests only. */
  placement: joinRequestPlacementViewSchema.nullable(),
  /** `null` unless approved, or when the placement is outside the viewer's reach. */
  grantedRole: organizationRoleRefSchema.nullable(),
  version: z.number().int().positive(),
});
export type CompanyJoinRequestView = z.infer<typeof companyJoinRequestViewSchema>;

/** The operator's view (`admin-api.md` §2). */
export const adminJoinRequestViewSchema = companyJoinRequestViewSchema.extend({
  organization: z.object({ id: uuidSchema, name: z.string(), status: organizationStatusSchema }),
  routing: organizationJoinRequestRoutingSchema.nullable(),
  operatorReason: organizationJoinRequestOperatorReasonSchema.nullable(),
  origin: organizationJoinRequestOriginSchema,
  salesChannelId: uuidSchema.nullable(),
});
export type AdminJoinRequestView = z.infer<typeof adminJoinRequestViewSchema>;

// --- lists (WP-5, WP-6) -----------------------------------------------------------

/** `GET /api/v1/me/join-request` — the registrant's latest request, open or decided in the last 30 days. */
export const registrantJoinRequestResponseSchema = z.object({ data: registrantJoinRequestViewSchema.nullable() });
export type RegistrantJoinRequestResponse = z.infer<typeof registrantJoinRequestResponseSchema>;

export const JOIN_REQUEST_LIST_PAGE_SIZE_DEFAULT = 20;
export const JOIN_REQUEST_LIST_PAGE_SIZE_MAX = 100;

const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(JOIN_REQUEST_LIST_PAGE_SIZE_MAX).default(JOIN_REQUEST_LIST_PAGE_SIZE_DEFAULT),
};

/** Offset paging: `page` is 1-based, `total` the rows the filters match across every page. */
const joinRequestListMetaSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});

/**
 * `GET /api/v1/organizations/mine/join-requests` (`storefront-api.md` §3):
 * `pending` oldest first; `decided` the last 90 days, newest decision first.
 */
export const companyJoinRequestListQuerySchema = z.object({
  state: z.enum(['pending', 'decided']).default('pending'),
  ...pageQuery,
});
export type CompanyJoinRequestListQuery = z.infer<typeof companyJoinRequestListQuerySchema>;

export const companyJoinRequestListResponseSchema = z.object({
  data: z.array(companyJoinRequestViewSchema),
  meta: joinRequestListMetaSchema,
});
export type CompanyJoinRequestListResponse = z.infer<typeof companyJoinRequestListResponseSchema>;

/**
 * `GET /api/v1/admin/organization-join-requests` (`admin-api.md` §2). `state`
 * is one state, `decided` (approved, rejected, withdrawn, expired) or `all`;
 * `sort` is `createdAt` (oldest first, the default) or `-createdAt`.
 */
export const adminJoinRequestListQuerySchema = z.object({
  state: z.enum([...ORGANIZATION_JOIN_REQUEST_STATES, 'decided', 'all']).default('pending'),
  routing: organizationJoinRequestRoutingSchema.optional(),
  organizationId: uuidSchema.optional(),
  sort: z.enum(['createdAt', '-createdAt']).default('createdAt'),
  ...pageQuery,
});
export type AdminJoinRequestListQuery = z.infer<typeof adminJoinRequestListQuerySchema>;

export const adminJoinRequestListResponseSchema = z.object({
  data: z.array(adminJoinRequestViewSchema),
  meta: joinRequestListMetaSchema,
});
export type AdminJoinRequestListResponse = z.infer<typeof adminJoinRequestListResponseSchema>;

// --- placements (research R-30) --------------------------------------------------

export const JOIN_REQUEST_PLACEMENTS_LIMIT_DEFAULT = 50;
export const JOIN_REQUEST_PLACEMENTS_LIMIT_MAX = 100;

/**
 * The placements an approval of one request may name, for the one asking: the
 * target first when it is eligible, then its live, `active` branches the
 * decider may choose, in `path` order.
 */
export const joinRequestPlacementListSchema = z.object({
  items: z.array(
    z.object({
      organizationId: uuidSchema,
      name: z.string(),
      /** Exactly one item, first, when it is eligible. */
      isTarget: z.boolean(),
      parentOrganizationId: uuidSchema.nullable(),
      /** `0` for the target, `1` for its children, … */
      depth: z.number().int().nonnegative(),
      /** The placement's roles, in the role editor's order. */
      roles: z.array(organizationRoleRefSchema),
      /** The placement's predefined *Member* — preselected. */
      defaultOrganizationRoleId: uuidSchema,
    }),
  ),
  /** Eligible placements matching `q`. */
  total: z.number().int().nonnegative(),
});
export type JoinRequestPlacementList = z.infer<typeof joinRequestPlacementListSchema>;

export const joinRequestPlacementsQuerySchema = z.object({
  q: z.string().trim().max(255).optional(),
  limit: z.coerce.number().int().min(1).max(JOIN_REQUEST_PLACEMENTS_LIMIT_MAX).default(JOIN_REQUEST_PLACEMENTS_LIMIT_DEFAULT),
});
export type JoinRequestPlacementsQuery = z.infer<typeof joinRequestPlacementsQuerySchema>;

// --- bodies ----------------------------------------------------------------------

const expectedVersionSchema = z.number().int().positive();

/** Approve: absent placement = the target; absent role = the placement's *Member*. */
export const approveJoinRequestBodySchema = z.object({
  placementOrganizationId: uuidSchema.optional(),
  organizationRoleId: uuidSchema.optional(),
  expectedVersion: expectedVersionSchema,
});
export type ApproveJoinRequestBody = z.infer<typeof approveJoinRequestBodySchema>;

export const rejectJoinRequestBodySchema = z.object({
  reason: z.string().trim().max(JOIN_REQUEST_REJECTION_REASON_MAX).optional(),
  expectedVersion: expectedVersionSchema,
});
export type RejectJoinRequestBody = z.infer<typeof rejectJoinRequestBodySchema>;

export const withdrawJoinRequestBodySchema = z.object({ expectedVersion: expectedVersionSchema });
export type WithdrawJoinRequestBody = z.infer<typeof withdrawJoinRequestBodySchema>;

// --- the registration-conflict policy (`registration-conflict-policy.md` §2) -----

/** What the policy point `organizations.registrationConflict` is asked with. No name, no tax ID. */
export const RegistrationConflictInputSchema = z
  .object({
    /** The request's resolved channel; null outside a request. */
    salesChannelId: uuidSchema.nullable(),
    taxIdScope: taxIdScopeSchema,
    /** What the one tax-ID lookup answered; `none` never reaches the point. */
    match: z.enum(['one', 'ambiguous']),
    /** The resolved target, null when `match` is `ambiguous`. */
    target: z
      .object({
        organizationId: uuidSchema,
        isRoot: z.boolean(),
        status: organizationStatusSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type RegistrationConflictInput = z.infer<typeof RegistrationConflictInputSchema>;

export const RegistrationConflictVerdictSchema = z.object({ decision: z.enum(['refuse', 'join_request']) }).strict();
export type RegistrationConflictVerdict = z.infer<typeof RegistrationConflictVerdictSchema>;

/**
 * `organizations.registrationConflict` (`specs/188-policy-points/`, research
 * R-9): what a registration on a tax ID that already exists does — `refuse`
 * (today's `409 ORGANIZATION_TAX_ID_EXISTS`) or `join_request`. A `chain`
 * point: the setting `organizations.registration.conflict_policy` is the
 * owner's default, and a contributed participant refines it with
 * `(input, previous)`. No substitute is declared, so a participant that
 * throws, overruns its budget or answers outside the schema fails the whole
 * evaluation, which the owner reads as `refuse` (fail-closed). The verdict
 * carries no reason code.
 */
export const REGISTRATION_CONFLICT_POLICY_POINT = definePolicyPoint({
  id: 'organizations.registrationConflict',
  combiner: 'chain',
  input: RegistrationConflictInputSchema,
  verdict: RegistrationConflictVerdictSchema,
  defaultReasonCodes: [],
});

// --- events (`organization` family, research R-25) --------------------------------

export const ORGANIZATION_JOIN_REQUEST_CREATED_EVENT = 'organization.join_request.created.v1' as const;
export const ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT = 'organization.join_request.decided.v1' as const;

export interface OrganizationJoinRequestCreatedEvent {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly requestId: string;
  readonly organizationId: string;
  readonly customerAccountId: string;
}

export interface OrganizationJoinRequestDecidedEvent {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly requestId: string;
  readonly organizationId: string;
  readonly customerAccountId: string;
  readonly outcome: 'approved' | 'rejected' | 'withdrawn' | 'expired';
  readonly decidedByKind: OrganizationJoinRequestDecidedByKind;
  /** The Organization the person was placed in — the target or a branch; null unless `approved`. */
  readonly placementOrganizationId: string | null;
}

// --- the port --------------------------------------------------------------------

/**
 * Container name: `organizationJoinRequestPort`. Owner: `organizations`.
 *
 * Join requests for server-side callers — a deployment, an integration, another
 * module. Each method runs one audited Command of `contracts/join-requests.md`
 * §1 with the ambient actor (`system` under a system scope). **No permission is
 * checked here**: the caller is the gate. Never resolve it for a
 * customer-facing route; the storefront routes are the customer surface. The
 * registration-conflict policy is **not** consulted — a caller asking
 * explicitly is not a registration. Call it after your own commit.
 *
 * Owner off: `organizations` is non-deactivatable; the gate is never closed.
 */
export interface OrganizationJoinRequestPort {
  /**
   * For an existing account in its own personal Organization. Refusals: `404`
   * target, `409 ORGANIZATION_JOIN_REQUEST_OPEN`, `409 …_NOT_APPROVABLE`
   * (`account_unavailable`, `account_moved`), `429 …_LIMIT`.
   */
  requestToJoin(input: { customerAccountId: string; organizationId: string; note?: string | null }): Promise<OrganizationJoinRequestView>;
  /**
   * `placementOrganizationId`: absent = the target; else the target or an
   * Organization below it (any of them — the caller is the gate).
   * `organizationRoleId`: a role **of the placement**; absent = its *Member*.
   * Refusals: `404` placement or role, `409 …_DECIDED`, `409 …_NOT_APPROVABLE`.
   */
  approve(input: {
    requestId: string;
    placementOrganizationId?: string;
    organizationRoleId?: string;
    expectedVersion?: number;
  }): Promise<OrganizationJoinRequestView>;
  /** The placements an approval of `requestId` may name, for a server-side caller (R-30). */
  listPlacements(input: { requestId: string; q?: string; limit?: number }): Promise<JoinRequestPlacementList>;
  reject(input: { requestId: string; reason?: string | null; expectedVersion?: number }): Promise<OrganizationJoinRequestView>;
  withdraw(input: { requestId: string; expectedVersion?: number }): Promise<OrganizationJoinRequestView>;
  /** The account's open request, if any. */
  findOpenForAccount(customerAccountId: string): Promise<OrganizationJoinRequestView | null>;
}
