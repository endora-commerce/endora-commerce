// @endora-commerce/contracts — MFA module (feature 042).
//
// Source-of-truth Zod schemas for the MFA boundary: TOTP enrolment/verification,
// the two-step login result, federated sign-in, and admin reset/enforcement.
// Provider client secrets are NOT modelled here — they are backend config/env.

import { z } from 'zod';
import { cartMergeOutcomePublicSchema } from './organizations.js';

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

/** Identity surface a subject belongs to. */
export const mfaSubjectTypeSchema = z.enum(['customer', 'admin']);
export type MfaSubjectType = z.infer<typeof mfaSubjectTypeSchema>;

/** Supported federated identity providers. */
export const mfaSocialProviderSchema = z.enum(['google', 'microsoft']);
export type MfaSocialProvider = z.infer<typeof mfaSocialProviderSchema>;

// ---------------------------------------------------------------------------
// Federated sign-in availability (issue #193)
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/auth/{customer|admin}/oauth/providers` — public, unauthenticated.
 *
 * The providers a sign-in surface can actually complete a hand-off with. A
 * provider is listed only when **both** halves hold: client credentials are
 * configured for it (backend env, never Settings) *and* the surface's
 * `mfa.*.<provider>_enabled` setting is on for the request's sales channel.
 *
 * A provider missing either half is **absent from the array**, not present with
 * a `false` flag. That asymmetry is the contract's job: a frontend deciding
 * "render this button or not" must not be handed a reason to render a control
 * whose click leads back to the login screen with an error. Both settings
 * default to `false`, so the honest answer on a fresh deployment is `[]`.
 *
 * The route belongs to `mfa` and is gated at its registration seam, so a
 * switched-off module answers 503 `MODULE_DISABLED`. Frontends still project
 * absence from `/module-presence` first and treat the 503 as defence in depth —
 * absence is projected, never inferred from a status code.
 */
export const federatedSignInOptionsResponseSchema = z.object({
  providers: z.array(mfaSocialProviderSchema),
});
export type FederatedSignInOptionsResponse = z.infer<
  typeof federatedSignInOptionsResponseSchema
>;

/**
 * The `error` a refused federated sign-in carries back to the storefront or the Admin UI:
 * `/login?error=<code>` (issues #789, #813). A code, never a sentence — each frontend words
 * it in its own copy and reads any other value as its generic sign-in failure
 * (`specs/conventions/module-i18n.md`, URL-borne errors). These are redirect codes, not API
 * `error.code` values, which is why they are lower-case and fall outside `errorCodeRe`.
 *
 * - `unknown_provider` — the provider in the path is not one the platform supports.
 * - `provider_unavailable` — the provider is not configured or not enabled for the channel.
 * - `sign_in_cancelled` — the provider answered with an error, or the callback is incomplete.
 * - `sign_in_expired` — the transaction is gone or belongs to another browser.
 * - `sign_in_failed` — the code exchange with the provider failed.
 * - `email_unverified` — the provider's e-mail address is not verified.
 * - `no_matching_account` — no account matches the provider identity.
 * - `account_blocked` — the matched account is blocked.
 * - `registration_disabled_in_channel` — no account exists and personal (org-less)
 *   registration is off on the channel the sign-in started on
 *   (`customers.allow_registration_without_organization`), so none was created. Business
 *   registration is not affected.
 * - `mfa_setup_required` — a second factor is enforced and not set up yet.
 * - `sales_channel_sign_in_required` — no account exists and the store is closed to
 *   anonymous visitors, so none was created.
 * - `sales_channel_not_permitted` — the account's Organization may not use this store.
 */
export const federatedSignInErrorCodeSchema = z.enum([
  'unknown_provider',
  'provider_unavailable',
  'sign_in_cancelled',
  'sign_in_expired',
  'sign_in_failed',
  'email_unverified',
  'no_matching_account',
  'account_blocked',
  'registration_disabled_in_channel',
  'mfa_setup_required',
  'sales_channel_sign_in_required',
  'sales_channel_not_permitted',
  // An identity no account has linked, whose e-mail address belongs to an
  // existing account. Nothing is written: the account holder signs in with
  // their password and links the provider from account settings.
  'account_link_required',
]);
export type FederatedSignInErrorCode = z.infer<typeof federatedSignInErrorCodeSchema>;

/**
 * The `?error=` a refused **link** is sent back to the account settings page
 * with: a code, never a sentence. The provider's own refusals keep their
 * sign-in spelling; `identity_linked_elsewhere` is a provider identity another
 * account has already linked.
 */
export const federatedLinkErrorCodeSchema = z.enum([
  'unknown_provider',
  'provider_unavailable',
  'sign_in_cancelled',
  'sign_in_expired',
  'sign_in_failed',
  'identity_linked_elsewhere',
]);
export type FederatedLinkErrorCode = z.infer<typeof federatedLinkErrorCodeSchema>;

/**
 * The query parameter the customer callback adds to the storefront's
 * `/auth/federated/complete` for a **link** hand-off, so the storefront sends a
 * refused redemption back to the account settings page rather than to the
 * sign-in page — the browser is already signed in.
 */
export const FEDERATED_LINK_INTENT_PARAM = 'intent';
export const FEDERATED_LINK_INTENT_VALUE = 'link';

// ---------------------------------------------------------------------------
// Federated customer sign-in hand-off (issue #1279)
// ---------------------------------------------------------------------------

/**
 * The storefront route the customer callback sends the browser to, on the sales
 * channel's own storefront origin (`sales_channels.storefront_url`, else
 * `STOREFRONT_BASE_URL`): `<origin>/auth/federated/complete?code=<code>`. Not
 * language-prefixed. The storefront redeems the code server-to-server through
 * `POST /api/v1/auth/customer/oauth/exchange` and sets its own cookies, so the
 * sign-in works when the API is served from another host than the storefront.
 */
export const FEDERATED_SIGN_IN_COMPLETE_PATH = '/auth/federated/complete';

/** Seconds a hand-off code can be redeemed for; it is single-use either way. */
export const FEDERATED_SIGN_IN_HANDOFF_TTL_SECONDS = 60;

/**
 * `GET /api/v1/auth/customer/oauth/:provider/start` query. `binding` is the
 * SHA-256 (lower-case hex) of the secret the storefront put in its own
 * `b2b_federated_binding` cookie before redirecting here; the exchange is
 * answered only for a caller presenting that secret, so a hand-off code cannot be
 * redeemed from another browser (login CSRF, history replay). Required on the
 * customer surface: a start without it is sent back to `/login?error=sign_in_failed`.
 */
/** 32 random bytes, base64url without padding. */
const handoffTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const customerFederatedSignInStartQuerySchema = z.object({
  next: z.string().max(2048).optional(),
  salesChannel: z.string().optional(),
  binding: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * A link ticket (`POST /api/v1/account/mfa/social-links/:provider/link`):
   * this start links the provider identity to the account that asked for the
   * ticket instead of signing anybody in. Single-use; an unknown, expired or
   * used one is sent back to the account settings page with `sign_in_expired`.
   */
  linkTicket: handoffTokenSchema.optional(),
});
export type CustomerFederatedSignInStartQuery = z.infer<typeof customerFederatedSignInStartQuerySchema>;

/**
 * `POST /api/v1/auth/customer/oauth/exchange` body: the hand-off `code` from the
 * landing URL and the raw `binding` secret from the storefront's cookie.
 */
export const federatedSignInExchangeRequestSchema = z
  .object({
    code: handoffTokenSchema,
    binding: handoffTokenSchema,
  })
  .strict();
export type FederatedSignInExchangeRequest = z.infer<typeof federatedSignInExchangeRequestSchema>;

/** A path on the storefront: starts with `/`, never `//`. Carries the language prefix. */
const storefrontRedirectPathSchema = z
  .string()
  .min(1)
  .refine((path) => path.startsWith('/') && !path.startsWith('//'), {
    message: 'Must be a root-relative path',
  });

/**
 * `POST /api/v1/auth/customer/oauth/exchange` answer — the same kinds of answer
 * the password sign-in gives. `authenticated`: the session arrives as
 * `Set-Cookie: b2b_session` (as from `POST /api/v1/auth/customer/login`) and
 * `basketMerge` is the signed-out basket's merge. `mfaRequired`: the storefront
 * keeps `challengeId` in its second-step cookie and sends the buyer to
 * `redirectPath`, the code screen. A second factor still to be set up, and every
 * refusal, never reaches the exchange: the callback sends those to
 * `/login?error=<code>`. Every failure is `400 MFA_FEDERATED_HANDOFF_INVALID`.
 */
export const federatedSignInExchangeResponseSchema = z.object({
  data: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('authenticated'),
      redirectPath: storefrontRedirectPathSchema,
      basketMerge: cartMergeOutcomePublicSchema.nullable(),
      /** Always `null` (issue #3096). @deprecated since 0.117.0; use `basketMerge` instead. */
      cartMerge: cartMergeOutcomePublicSchema.nullable(),
    }),
    z.object({
      status: z.literal('mfaRequired'),
      challengeId: z.string().min(1),
      redirectPath: storefrontRedirectPathSchema,
    }),
    // A link hand-off: the identity is now linked to the account whose own
    // session the storefront forwarded. No session is issued; the browser
    // already has one.
    z.object({
      status: z.literal('linked'),
      provider: mfaSocialProviderSchema,
      redirectPath: storefrontRedirectPathSchema,
    }),
  ]),
});
export type FederatedSignInExchangeResponse = z.infer<typeof federatedSignInExchangeResponseSchema>;

// ---------------------------------------------------------------------------
// Two-step login result (replaces the inline `twoFactorCode` shape)
// ---------------------------------------------------------------------------

/**
 * Discriminated result returned by the first login step (email+password) and
 * by the OAuth callback. Only `authenticated` carries/sets a session cookie;
 * the other two hand the client an opaque ticket for the second step.
 */
export const mfaLoginResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('authenticated') }),
  z.object({ status: z.literal('mfaRequired'), challengeId: z.string().min(1) }),
  z.object({
    status: z.literal('mfaSetupRequired'),
    setupTicket: z.string().min(1),
  }),
]);
export type MfaLoginResult = z.infer<typeof mfaLoginResultSchema>;

/** Second-step verification — a 6-digit TOTP code or a recovery code. */
export const mfaVerifyRequestSchema = z.object({
  challengeId: z.string().min(1),
  code: z.string().min(6).max(20),
});
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequestSchema>;

/**
 * `POST /api/v1/auth/{customer|admin}/mfa/verify` — the second step completed
 * (issue #1352). The session arrives as `Set-Cookie`, beside the known-device
 * cookie. `basketMerge` is present only on the customer surface, when the request
 * carried a guest basket the merge acted on — as in
 * `customerSignInResponseSchema`'s `authenticated` arm. An administrator has no
 * basket, so the admin surface never answers it.
 */
export const mfaVerifyResponseSchema = z.object({
  data: z.object({
    status: z.literal('authenticated'),
    basketMerge: cartMergeOutcomePublicSchema.optional(),
    /** No longer answered (issue #3096). @deprecated since 0.117.0; use `basketMerge` instead. */
    cartMerge: cartMergeOutcomePublicSchema.optional(),
  }),
});
export type MfaVerifyResponse = z.infer<typeof mfaVerifyResponseSchema>;

// ---------------------------------------------------------------------------
// Self-service enrolment
// ---------------------------------------------------------------------------

/** Optional setup ticket for the enforced-but-unenrolled flow (no session yet). */
export const mfaSetupTicketBodySchema = z.object({
  setupTicket: z.string().min(1).optional(),
});

export const mfaSetupResponseSchema = z.object({
  /** base32 secret for manual entry. */
  secret: z.string().min(1),
  /** otpauth:// URI — what an authenticator app enrols from. */
  otpauthUri: z.string().min(1),
  /**
   * The QR code of `otpauthUri`, as an SVG document drawn by the server
   * (`specs/166-mfa-totp-hardening/`). Static markup with no script; render it
   * as an image (e.g. a `data:image/svg+xml` URI), not as HTML.
   */
  qrSvg: z.string().min(1),
});
export type MfaSetupResponse = z.infer<typeof mfaSetupResponseSchema>;

export const mfaActivateRequestSchema = z.object({
  code: z.string().length(6),
  setupTicket: z.string().min(1).optional(),
});
export type MfaActivateRequest = z.infer<typeof mfaActivateRequestSchema>;

export const mfaActivateResponseSchema = z.object({
  recoveryCodes: z.array(z.string()).length(10),
});
export type MfaActivateResponse = z.infer<typeof mfaActivateResponseSchema>;

/**
 * Enforced-but-unenrolled flow (feature 042, US3). The setup ticket replaces a
 * session for the forced-enrolment screen: `begin` returns the secret, and
 * `complete` activates + upgrades the ticket to a full session.
 */
export const mfaSetupTicketBeginSchema = z.object({
  setupTicket: z.string().min(1),
});
export type MfaSetupTicketBegin = z.infer<typeof mfaSetupTicketBeginSchema>;

export const mfaSetupTicketCompleteSchema = z.object({
  setupTicket: z.string().min(1),
  code: z.string().length(6),
});
export type MfaSetupTicketComplete = z.infer<typeof mfaSetupTicketCompleteSchema>;

/**
 * `POST /api/v1/auth/{customer|admin}/mfa/setup-ticket/complete` — the
 * enforced enrolment completed and the session issued (issue #1352). The
 * second step's answer plus the recovery codes the activation minted, shown
 * once (`mfaActivateResponseSchema`). `basketMerge` follows
 * {@link mfaVerifyResponseSchema}: customer surface only, present when a guest
 * basket was merged.
 */
export const mfaSetupTicketCompleteResponseSchema = z.object({
  data: mfaVerifyResponseSchema.shape.data.extend(mfaActivateResponseSchema.shape),
});
export type MfaSetupTicketCompleteResponse = z.infer<typeof mfaSetupTicketCompleteResponseSchema>;

/** Re-auth for self-disable: current password, or a current TOTP/recovery code. */
export const mfaDisableRequestSchema = z
  .object({
    password: z.string().min(1).optional(),
    code: z.string().min(6).max(20).optional(),
  })
  .refine((v) => Boolean(v.password) || Boolean(v.code), {
    message: 'Either password or code is required to disable two-step verification.',
  });
export type MfaDisableRequest = z.infer<typeof mfaDisableRequestSchema>;

export const mfaRegenerateRequestSchema = z.object({
  code: z.string().length(6),
});
export type MfaRegenerateRequest = z.infer<typeof mfaRegenerateRequestSchema>;

/**
 * Why an account may not sever a federated identity (issue #194).
 *
 * `last_credential` — it is the account's only link, and the platform cannot
 * tell whether its holder has ever chosen a password: an account created by a
 * social sign-in is given a random one at signup. Removing the link could
 * therefore remove the only credential its holder can use, so it is refused
 * until another credential is in place.
 */
export const mfaSocialUnlinkBlockedReasonSchema = z.enum(['last_credential']);
export type MfaSocialUnlinkBlockedReason = z.infer<typeof mfaSocialUnlinkBlockedReasonSchema>;

export const mfaSocialLinkSummarySchema = z.object({
  provider: mfaSocialProviderSchema,
  email: z.string(),
  linkedAt: z.string(),
  /** The surface renders the unlink control from this, never from its own guess. */
  canUnlink: z.boolean(),
  unlinkBlockedReason: mfaSocialUnlinkBlockedReasonSchema.nullable(),
});
export type MfaSocialLinkSummary = z.infer<typeof mfaSocialLinkSummarySchema>;

/** `DELETE {prefix}/social-links/:provider` — one link per provider per account. */
export const mfaSocialUnlinkParamsSchema = z.object({
  provider: mfaSocialProviderSchema,
});
export type MfaSocialUnlinkParams = z.infer<typeof mfaSocialUnlinkParamsSchema>;

export const mfaSocialUnlinkResponseSchema = z.object({
  status: z.literal('unlinked'),
  provider: mfaSocialProviderSchema,
});
export type MfaSocialUnlinkResponse = z.infer<typeof mfaSocialUnlinkResponseSchema>;

/**
 * `POST /api/v1/account/mfa/social-links/:provider/link` — a fresh proof that
 * the account holder is present: the account password, or a current
 * second-factor code (a TOTP or a recovery code). Exactly as switching two-step
 * verification off asks for one.
 */
export const mfaSocialLinkTicketRequestSchema = z
  .object({
    password: z.string().min(1).optional(),
    code: z.string().min(6).max(20).optional(),
  })
  .refine((v) => Boolean(v.password) || Boolean(v.code), {
    message: 'Either password or code is required to link a sign-in provider.',
  });
export type MfaSocialLinkTicketRequest = z.infer<typeof mfaSocialLinkTicketRequestSchema>;

/**
 * The single-use ticket the storefront sends the browser to the customer OAuth
 * `start` with (`?linkTicket=`). Lives five minutes, and links only to the
 * account that asked for it, redeemed only with that account's own session.
 */
export const mfaSocialLinkTicketResponseSchema = z.object({
  data: z.object({ ticket: handoffTokenSchema }),
});
export type MfaSocialLinkTicketResponse = z.infer<typeof mfaSocialLinkTicketResponseSchema>;

/**
 * Why the account may not switch its second factor off (issue #935).
 *
 * `factor_required` — it is the account's last second factor, and a
 * requirement is in force for it: a setting, an administrator's role or a
 * customer's organization. The same verdict refuses `POST …/mfa/disable` with
 * `409 MFA_LAST_FACTOR_REQUIRED`.
 */
export const mfaDisableBlockedReasonSchema = z.enum(['factor_required']);
export type MfaDisableBlockedReason = z.infer<typeof mfaDisableBlockedReasonSchema>;

export const mfaStatusResponseSchema = z.object({
  totpActive: z.boolean(),
  recoveryCodesRemaining: z.number().int().nonnegative(),
  totpEnabledForScope: z.boolean(),
  totpEnforcedForScope: z.boolean(),
  /** The surface renders the disable control from this, never from its own guess (issue #935). */
  canDisable: z.boolean(),
  disableBlockedReason: mfaDisableBlockedReasonSchema.nullable(),
  socialLinks: z.array(mfaSocialLinkSummarySchema),
});
export type MfaStatusResponse = z.infer<typeof mfaStatusResponseSchema>;

// ---------------------------------------------------------------------------
// Organization enforcement policy
// ---------------------------------------------------------------------------

export const mfaOrgPolicyRequestSchema = z.object({
  enforceTotp: z.boolean(),
});
export type MfaOrgPolicyRequest = z.infer<typeof mfaOrgPolicyRequestSchema>;

export const mfaOrgPolicyResponseSchema = z.object({
  enforceTotp: z.boolean(),
});
export type MfaOrgPolicyResponse = z.infer<typeof mfaOrgPolicyResponseSchema>;

// ---------------------------------------------------------------------------
// Admin reset
// ---------------------------------------------------------------------------

export const mfaResetBulkRequestSchema = z.union([
  z.object({ customerIds: z.array(z.string().uuid()).min(1).max(1000) }),
  z.object({ organizationId: z.string().uuid() }),
]);
export type MfaResetBulkRequest = z.infer<typeof mfaResetBulkRequestSchema>;

export const mfaResetResultSchema = z.object({ affected: z.boolean() });
export type MfaResetResult = z.infer<typeof mfaResetResultSchema>;

export const mfaResetBulkResultSchema = z.object({
  requested: z.number().int().nonnegative(),
  affected: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type MfaResetBulkResult = z.infer<typeof mfaResetBulkResultSchema>;

// ---------------------------------------------------------------------------
// Setting codes (single source for both manifest and resolver)
// ---------------------------------------------------------------------------

/**
 * Why a second-factor requirement cannot be met on this instance: `mfa` has no
 * `MFA_SECRET_ENCRYPTION_KEY`, so it serves no enrolment route (issue #930).
 * One spelling for every refusal and notice that says so — the
 * `mfa.admin.totp_enforced` write, its Settings notice, and a role's
 * two-factor flag — as `details.reason` and as the sentence token.
 */
export const ENCRYPTION_KEY_MISSING = 'encryption_key_missing' as const;

/**
 * Issue #947 — sentence token for customer-side refusals; `details.reason`
 * stays `ENCRYPTION_KEY_MISSING`. Carried as `details.code` by the refusal of
 * `mfa.storefront.totp_enforced` and of an organization's policy, whose
 * sentence names customers rather than administrators.
 */
export const CUSTOMER_ENCRYPTION_KEY_MISSING = 'customer_encryption_key_missing' as const;

export const MFA_SETTING_CODES = {
  /**
   * Feature 074 — the operator-activation control (Constitution XVII). It sits
   * above the eight policy switches below rather than beside them: those decide
   * *which* second factor a surface offers, this decides whether the module is
   * present at all.
   */
  ACTIVATION: 'mfa.enabled',
  ADMIN_TOTP_ENABLED: 'mfa.admin.totp_enabled',
  ADMIN_TOTP_ENFORCED: 'mfa.admin.totp_enforced',
  STOREFRONT_TOTP_ENABLED: 'mfa.storefront.totp_enabled',
  STOREFRONT_TOTP_ENFORCED: 'mfa.storefront.totp_enforced',
  ADMIN_GOOGLE_ENABLED: 'mfa.admin.google_enabled',
  ADMIN_MICROSOFT_ENABLED: 'mfa.admin.microsoft_enabled',
  STOREFRONT_GOOGLE_ENABLED: 'mfa.storefront.google_enabled',
  STOREFRONT_MICROSOFT_ENABLED: 'mfa.storefront.microsoft_enabled',
} as const;

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** How many subjects hold an active second factor, split by identity store. */
export const mfaActiveEnrolmentCountsSchema = z.object({
  admins: z.number().int().nonnegative(),
  customers: z.number().int().nonnegative(),
});
export type MfaActiveEnrolmentCounts = z.infer<typeof mfaActiveEnrolmentCountsSchema>;

/**
 * Container name: `mfaEnrolmentCountPort`. Owner: `mfa`.
 *
 * How many people would lose their second factor. Read by `/platform/modules`
 * before an operator switches this module off, so the confirmation dialog can
 * say "14 administrators and 320 customers currently use a second factor"
 * instead of only naming the capability.
 *
 * **It is read while `mfa` is still on**, which is the whole reason it can be a
 * port at all: the dialog renders before the flip, so the gate on this
 * registration is open at exactly the moment the question is asked. A count
 * taken *after* deactivation would be a read of `mfa_enrolments` through a
 * closed gate, which is why "refuse the login of an enrolled subject while the
 * module is off" was ruled unimplementable (D-96.7).
 *
 * The caller therefore decides presence before it resolves this, and treats a
 * failed read as "count unavailable" — a number that cannot be fetched must
 * never stop an operator switching a module off.
 */
export interface MfaEnrolmentCountPort {
  /** Subjects with an `active` (confirmed) TOTP enrolment, right now. */
  countActiveEnrolments(): Promise<MfaActiveEnrolmentCounts>;
}

/**
 * Container name: `mfaDeactivationGuardPort`. Owner: `mfa`.
 *
 * Whether switching this module off would withdraw a second factor the
 * platform currently **requires** of administrators. `/platform/modules` asks
 * it before an operator switches `mfa` off and refuses the switch-off while the
 * answer is `true` (`MFA_DEACTIVATION_BLOCKED`): the requirement is turned off
 * first, as its own deliberate change, and only then the module. Off still
 * means no second factor (D-96); what this adds is that the one switch no
 * longer silently takes the administrator requirement with it.
 *
 * The requirement has **two sources** since issue #349: the platform-wide
 * setting `mfa.admin.totp_enforced`, and any admin role whose
 * `requiresTwoFactor` is set. Either one blocks the switch-off.
 *
 * Read while the module is still on, through an open gate, for the reason
 * {@link MfaEnrolmentCountPort} gives. Unlike that count, a read that fails is
 * **not** tolerated: an unanswered "is a second factor required?" refuses the
 * switch-off rather than letting it through.
 */
export interface MfaDeactivationGuardPort {
  /**
   * Whether a second factor is required of any administrator: the setting
   * `mfa.admin.totp_enforced`, or a role with `requiresTwoFactor`.
   */
  isAdminSecondFactorRequired(): Promise<boolean>;
  /**
   * The same answer, by source, so the refusal can name what to turn off:
   * whether the setting is on, and the codes of the roles that set the flag.
   */
  requirement(): Promise<MfaAdminSecondFactorRequirement>;
}

/** What requires administrators to use a second factor — see {@link MfaDeactivationGuardPort}. */
export interface MfaAdminSecondFactorRequirement {
  /** `mfa.admin.totp_enforced` is on. */
  readonly setting: boolean;
  /** Codes of the roles whose `requiresTwoFactor` is set, in role-list order. */
  readonly roleCodes: readonly string[];
}

/**
 * Why a second-factor requirement started binding these administrators: a
 * role's flag was turned on, a role with the flag was given to them, or
 * (issue #349, E-349-1) `mfa.admin.totp_enforced` was switched on.
 */
export type MfaAdminEnforcementTrigger = 'role_requirement_enabled' | 'role_assigned' | 'setting_enabled';

/** What {@link MfaAdminEnforcementPort.endUnprotectedAdminSessions} is told. */
export type MfaEndUnprotectedAdminSessionsOptions = {
  /** The acting administrator's own current session, which is kept. */
  readonly exceptSessionId?: string;
} & (
  | {
      readonly trigger: 'role_requirement_enabled' | 'role_assigned';
      /** The role whose requirement now binds them, for the audit row. */
      readonly roleCode: string;
    }
  | {
      readonly trigger: 'setting_enabled';
      /** The setting that now binds them, for the audit row. */
      readonly settingCode: string;
    }
);

/**
 * Container name: `mfaAdminEnforcementPort`. Owner: `mfa`.
 *
 * Issue #349 — what `admin_users` needs from `mfa` when a role's
 * `requiresTwoFactor` starts binding administrators, either because the flag
 * was turned on or because an administrator was given the role.
 *
 * An administrator session lasts thirty days, so a requirement applied only at
 * the next sign-in could stay unenforced for a month. An administrator with an
 * **active** enrolment keeps their sessions: `beginLogin` challenged them for
 * it, or they proved it by confirming the enrolment. The others were opened
 * without a second factor, and those end.
 *
 * Non-binding for `admin_users`: it resolves this only while `mfa` is present,
 * and with `mfa` absent the flag cannot be turned on at all
 * (`MFA_REQUIRED_FOR_ROLE_TWO_FACTOR`). `mfa` calls it itself when
 * `mfa.admin.totp_enforced` is switched on (issue #349, E-349-1).
 *
 * Without the encryption key no requirement is in force (issue #948, owner
 * ruling Q6), so none binds anybody: nothing is ended and nobody is counted.
 */
export interface MfaAdminEnforcementPort {
  /**
   * End every session and pending login of these administrators that is not
   * protected by an active second factor, sparing `exceptSessionId`. Records
   * one audit row when anybody was affected. Answers how many administrators
   * had no active enrolment, which is how many were signed out — `0`, and
   * nothing ended, where no second factor can be enrolled.
   */
  endUnprotectedAdminSessions(
    adminUserIds: readonly string[],
    options: MfaEndUnprotectedAdminSessionsOptions,
  ): Promise<number>;
  /** How many of these administrators have no active enrolment — the preview of the call above. */
  countUnprotected(adminUserIds: readonly string[]): Promise<number>;
  /** Whether a requirement set now can be met: `mfa` composed with its encryption key. */
  canEnforceAdminSecondFactor(): Promise<boolean>;
}

/**
 * Container name: `mfaEnrolmentStatePort`. Owner: `mfa`.
 *
 * Which of these subjects hold an **active** (confirmed) second factor, right
 * now. It is the source `twoFactorEnabled` is derived from on every response
 * that carries it — the admin user list and `/api/v1/admin/me`, the admin
 * customer detail, the organisation member panels, and the buyer's own
 * `GET /api/v1/me/customer`.
 *
 * Both identity stores hold a `two_factor_confirmed_at` column and **neither
 * has ever had a writer**, so the field derived from it was a provably
 * constant `false`: an operator, and a buyer reading their own account page,
 * were told "no second factor" about someone who had enrolled an hour earlier.
 * The live state is `mfa_enrolments`, which is this module's table, so this is
 * the only honest source.
 *
 * **Batched, not per row.** The callers are list surfaces; a per-row port would
 * put one query per admin user behind `/admin-users`. `subjectIds` is answered
 * as a subset, so a caller builds a `Set` and asks it per row.
 *
 * The record is `string[]` and never an entity: `MfaEnrolment` carries the
 * encrypted TOTP secret, its IV and its auth tag, and no consumer of this port
 * has any business holding those.
 *
 * **When `mfa` is absent this port is not resolved at all.** The gate on the
 * registration would refuse, and a 503 is the wrong answer for an admin list —
 * so both consumers decide presence with `effectiveState.isPresent('mfa')`
 * first and report `false`, which is not a fallback but the truth: with the
 * module off, no sign-in asks for a second factor, so no account is protected
 * by one. See the `degrades-without` entries in `admin_users`' and
 * `customer_accounts`' manifests for the sentence an operator is shown.
 */
export interface MfaEnrolmentStatePort {
  /**
   * The subset of `subjectIds` with an `active` enrolment of `subjectType`.
   * Order is not significant and an empty input answers an empty array without
   * touching the database.
   */
  activeSubjectIds(
    subjectType: MfaSubjectType,
    subjectIds: readonly string[],
  ): Promise<string[]>;
}
