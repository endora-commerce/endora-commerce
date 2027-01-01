import { z } from 'zod';
import { newsletterConsentTypeSchema } from './newsletter.js';
import { inlineRichTextDocSchema, type InlineRichText } from './page-builder-props.js';

/**
 * The communication-consent register (`specs/215-product-reviews/contracts/communication-consents.md`):
 * a customer's consents to e-mails that need one, owned by `customer_accounts`. A module that sends such
 * an e-mail declares its purpose in the registry and grants, reads and withdraws through the port. The
 * register never depends on that module: a consent can be listed and withdrawn while the module is off.
 */

const PURPOSE_CODE_MAX_LENGTH = 96;

/** `<moduleId>.<snake_case>`: the module that sends the e-mail, and what the e-mail is for. */
export const communicationConsentPurposeCodeSchema = z
  .string()
  .max(PURPOSE_CODE_MAX_LENGTH)
  .regex(/^[a-z_][a-z0-9_]*\.[a-z][a-z0-9_]*$/);

/** The values of {@link CommunicationConsentSource}. */
export const communicationConsentSourceSchema = z.enum(['checkout', 'account']);
/**
 * Where a consent was given.
 *
 * @extensible unknown values: show the consent without a source label and treat it as a valid grant.
 */
export type CommunicationConsentSource = z.infer<typeof communicationConsentSourceSchema>;
export const COMMUNICATION_CONSENT_SOURCES = communicationConsentSourceSchema.options;

/** The values of {@link CommunicationConsentWithdrawalSource}. */
export const communicationConsentWithdrawalSourceSchema = z.enum(['email_link', 'account', 'sender_changed']);
/**
 * How a consent ended: by the link of an e-mail, in the account, or by a newer consent to the sender's
 * new legal name (`sender_changed`).
 *
 * @extensible unknown values: treat the consent as withdrawn and show no source label.
 */
export type CommunicationConsentWithdrawalSource = z.infer<typeof communicationConsentWithdrawalSourceSchema>;
export const COMMUNICATION_CONSENT_WITHDRAWAL_SOURCES = communicationConsentWithdrawalSourceSchema.options;

/** The longest consent text the register stores; a longer one is not offered. */
export const COMMUNICATION_CONSENT_TEXT_MAX_LENGTH = 2_000;

/** The longest language tag BCP 47 asks an implementation to hold; a grant with a longer one is refused. */
export const COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH = 35;

/** The longest legal name of a sender a sales channel can state. */
export const COMMUNICATION_CONSENT_SENDER_NAME_MAX_LENGTH = 200;

/** The longest address of a privacy policy a sales channel can state. */
export const COMMUNICATION_CONSENT_PRIVACY_POLICY_URL_MAX_LENGTH = 2_000;

/** SHA-256 of a consent's wording exactly as shown, as lowercase hexadecimal. */
export const communicationConsentTextHashSchema = z.string().length(64).regex(/^[0-9a-f]{64}$/);

/** No withdrawal token is longer; a longer one is refused before it is opened. */
export const COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH = 512;

/**
 * Issue #3029 — the storefront address of a consent e-mail's `List-Unsubscribe` header, with the
 * withdrawal token in `?token=`, under the language prefix of the e-mail's other links. A POST of
 * `List-Unsubscribe=One-Click` (RFC 8058) withdraws what the e-mail's withdrawal link withdraws, through
 * `POST /api/v1/communication-consents/withdraw`, with nobody signed in: `200` with no body, `400` for a
 * request that is not a one-click POST, `422` for a token that withdraws nothing, `503` while that cannot be
 * told. A GET withdraws nothing: it leads (`303`) to the withdrawal link's page, which asks first.
 */
export const COMMUNICATION_CONSENT_ONE_CLICK_PATH = '/consent/withdraw/one-click';

/** `POST /api/v1/communication-consents/withdraw` and `…/withdraw/check`. */
export const communicationConsentWithdrawBodySchema = z
  .object({
    token: z
      .string()
      .min(1)
      .max(COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();
export type CommunicationConsentWithdrawBody = z.infer<typeof communicationConsentWithdrawBodySchema>;

/** What a customer is shown before they agree. Everything in it is stored as the proof. */
export const communicationConsentWordingSchema = z
  .object({
    /** The text the box is labelled with. It names who sends the e-mails. */
    text: z.string(),
    /** Shown under the box, and not part of what is ticked: how to withdraw, and who controls the data. */
    notice: z.string(),
    /** The privacy policy of the request's sales channel, linked under the box. */
    privacyPolicyUrl: z.string(),
    /** Of the three above; a grant sends it back. */
    textHash: communicationConsentTextHashSchema,
  })
  .strict();
export type CommunicationConsentWording = z.infer<typeof communicationConsentWordingSchema>;

/** One active consent of the signed-in customer. */
export const myCommunicationConsentSchema = z
  .object({
    /** Names the consent to `DELETE /api/v1/me/communication-consents/:consentId`. */
    id: z.uuid(),
    purposeCode: z.string(),
    /** The shop the consent was given to, by its present name; `null` when that sales channel is gone. */
    shopName: z.string().nullable(),
    /** The purpose's short name, or `null` while the module that declares it is not available. */
    label: z.string().nullable(),
    grantedAt: z.iso.datetime(),
    source: communicationConsentSourceSchema,
    /** The text the customer agreed to, as it was shown then. */
    text: z.string(),
  })
  .strict();
export type MyCommunicationConsent = z.infer<typeof myCommunicationConsentSchema>;

/**
 * How the proof of an account's consents is kept once the account is deleted and anonymised (issue #3755),
 * for telling the customer and the operator who deletes the account.
 */
export const communicationConsentProofKeepingSchema = z
  .object({
    /** Full years after the end of the year in which the consent ended or its last e-mail was sent. */
    years: z.number().int().positive(),
    /** Whether the proof keeps the e-mail address, encrypted. `false` while no usable key is configured. */
    addressKept: z.boolean(),
  })
  .strict();
export type CommunicationConsentProofKeeping = z.infer<typeof communicationConsentProofKeepingSchema>;

export const myCommunicationConsentsSchema = z
  .object({
    consents: z.array(myCommunicationConsentSchema),
    /** Whether any module that asks for such a consent is available. */
    offered: z.boolean(),
    /** Absent from a backend older than issue #3755, and while the period cannot be read: then say nothing about it. */
    proofKeeping: communicationConsentProofKeepingSchema.optional(),
  })
  .strict();
export type MyCommunicationConsents = z.infer<typeof myCommunicationConsentsSchema>;

/** `GET /api/v1/me/communication-consents`. */
export const myCommunicationConsentsResponseSchema = z.object({ data: myCommunicationConsentsSchema }).strict();

/** One consent of a customer as an administrator reads it, withdrawn or not: the whole proof. */
export const communicationConsentRecordSchema = z
  .object({
    id: z.uuid(),
    purposeCode: z.string(),
    /** The purpose's short name, or `null` while the module that declares it is not available. */
    label: z.string().nullable(),
    grantedAt: z.iso.datetime(),
    source: communicationConsentSourceSchema,
    salesChannelId: z.uuid(),
    /** The shop the consent was given to, by its present name; `null` when that sales channel is gone. */
    shopName: z.string().nullable(),
    /** The language the text was shown in. */
    language: z.string(),
    /** The text the customer agreed to, as it was shown then. */
    text: z.string(),
    /** What was shown under the text. Empty in a consent from before the register kept it. */
    notice: z.string(),
    /** The sender's legal name then. Empty in a consent from before the register kept it. */
    senderName: z.string(),
    /** The address of the privacy policy linked then. Empty in a consent from before the register kept it. */
    privacyPolicyUrl: z.string(),
    withdrawnAt: z.iso.datetime().nullable(),
    withdrawalSource: communicationConsentWithdrawalSourceSchema.nullable(),
    /** When the last e-mail went out under this consent; `null` while none has. */
    lastEmailAt: z.iso.datetime().nullable(),
  })
  .strict();
export type CommunicationConsentRecord = z.infer<typeof communicationConsentRecordSchema>;

/** `GET /api/v1/admin/customers/:id/communication-consents`. */
export const adminCustomerCommunicationConsentsResponseSchema = z
  .object({
    data: z.array(communicationConsentRecordSchema),
    /** Absent from a backend older than issue #3755, and while the period cannot be read: then say nothing about it. */
    proofKeeping: communicationConsentProofKeepingSchema.optional(),
  })
  .strict();
export type AdminCustomerCommunicationConsentsResponse = z.infer<typeof adminCustomerCommunicationConsentsResponseSchema>;

// --- the proof archive (`specs/215-product-reviews/contracts/consent-proofs.md`) ---

/**
 * For how many full years a proof was kept before the shop could set it; now the default of
 * `customer_accounts.kept_data_retention_years`.
 *
 * @deprecated since 0.119.0; use {@link DEFAULT_KEPT_DATA_RETENTION_YEARS} instead.
 */
export const COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS = 6;

/** The most proofs one lookup answers. */
export const COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT = 100;

/** The values of {@link CommunicationConsentProofEnding}. */
export const communicationConsentProofEndingSchema = z.enum([
  'email_link',
  'account',
  'sender_changed',
  'anonymized',
  'unsubscribed',
  'subscriber_deleted',
]);
/**
 * How an archived consent ended: as {@link CommunicationConsentWithdrawalSource}, or with the
 * anonymisation of its account (`anonymized`) when nobody had withdrawn it. A newsletter subscriber's
 * consent ends when they unsubscribe (`unsubscribed`), when an operator deletes the subscriber
 * (`subscriber_deleted`), or with the anonymisation of the account the subscriber belonged to.
 *
 * @extensible unknown values: treat the consent as ended and show no label for how.
 */
export type CommunicationConsentProofEnding = z.infer<typeof communicationConsentProofEndingSchema>;

/** The values of {@link CommunicationConsentProofKind}. */
export const communicationConsentProofKindSchema = z.enum(['account', 'newsletter']);
/**
 * Issue #3755 — what an archived consent was: one held on a customer account (this register's), or one a
 * newsletter subscriber gave (the `newsletter` module's, archived when the subscriber is erased).
 *
 * @extensible unknown values: show the proof without a label for its kind.
 */
export type CommunicationConsentProofKind = z.infer<typeof communicationConsentProofKindSchema>;
export const COMMUNICATION_CONSENT_PROOF_KINDS = communicationConsentProofKindSchema.options;

/** The values of {@link CommunicationConsentProofSource}. */
export const communicationConsentProofSourceSchema = z.enum([
  'checkout',
  'account',
  'cms-block',
  'storefront',
  'registration',
  'admin',
  'api',
]);
/**
 * Where an archived consent was given: a {@link CommunicationConsentSource} for an account's consent, a
 * newsletter consent source for a subscriber's.
 *
 * @extensible unknown values: show the proof without a source label.
 */
export type CommunicationConsentProofSource = z.infer<typeof communicationConsentProofSourceSchema>;

/** The values of {@link CommunicationConsentProofLookupReason}. */
export const communicationConsentProofLookupReasonSchema = z.enum([
  'customer_request',
  'complaint',
  'authority_request',
  'legal_claim',
]);
/**
 * Why a proof is looked up. A closed set, because the audit log keeps it and a typed reason would carry
 * the address searched for.
 *
 * @extensible unknown values: show the code as it is.
 */
export type CommunicationConsentProofLookupReason = z.infer<typeof communicationConsentProofLookupReasonSchema>;

/** `POST /api/v1/admin/communication-consent-proofs/lookup`. */
export const communicationConsentProofLookupBodySchema = z.discriminatedUnion('by', [
  z
    .object({
      by: z.literal('address'),
      address: z.string().trim().min(1).max(320).pipe(z.email()),
      reason: communicationConsentProofLookupReasonSchema,
    })
    .strict(),
  z
    .object({
      by: z.literal('order'),
      orderNumber: z.string().trim().min(1).max(64),
      reason: communicationConsentProofLookupReasonSchema,
    })
    .strict(),
]);
export type CommunicationConsentProofLookupBody = z.infer<typeof communicationConsentProofLookupBodySchema>;

/**
 * The proof of one consent of an anonymised account or an erased newsletter subscriber. It never holds the
 * address, only whether one is kept.
 */
export const communicationConsentProofSchema = communicationConsentRecordSchema
  .omit({ withdrawnAt: true, withdrawalSource: true })
  .extend({
    kind: communicationConsentProofKindSchema,
    /** The purpose of an account's consent; the consent's own code for a newsletter consent. */
    purposeCode: z.string(),
    /** A newsletter consent's type; `null` for an account's consent. */
    consentType: newsletterConsentTypeSchema.nullable(),
    source: communicationConsentProofSourceSchema,
    /** `null` when the sales channel was not recorded with a newsletter consent. */
    salesChannelId: z.uuid().nullable(),
    /** The wording as it was shown, as rich text; `null` for an account's consent, whose wording is plain. */
    textRich: inlineRichTextDocSchema.nullable(),
    /** When a double opt-in was confirmed; `null` without one, and for an account's consent. */
    confirmedAt: z.iso.datetime().nullable(),
    /** What was shown under the text. Empty in a consent from before the register kept it, `null` when not recorded. */
    notice: z.string().nullable(),
    /** The sender's legal name then. Empty in a consent from before the register kept it, `null` when not recorded. */
    senderName: z.string().nullable(),
    /**
     * The address of the privacy policy linked then. Empty in a consent from before the register kept it, `null`
     * when not recorded.
     */
    privacyPolicyUrl: z.string().nullable(),
    endedAt: z.iso.datetime(),
    ending: communicationConsentProofEndingSchema,
    /** What the consent was given with, such as `order`, and its id; both `null` when with nothing. */
    provenanceKind: z.string().nullable(),
    provenanceId: z.uuid().nullable(),
    archivedAt: z.iso.datetime(),
    /** From when the daily job deletes the proof. */
    deleteAfter: z.iso.datetime(),
    /** Whether the address is kept, encrypted. Without it the proof is found by its order only. */
    addressKept: z.boolean(),
  })
  .strict();
export type CommunicationConsentProof = z.infer<typeof communicationConsentProofSchema>;

export const communicationConsentProofLookupResultSchema = z
  .object({
    /** The one that ended last first, at most {@link COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT}. */
    proofs: z.array(communicationConsentProofSchema),
    /** Whether there are more than were answered. */
    truncated: z.boolean(),
    /** Addresses no configured key opens, so the answer may be incomplete. Zero for a search by order. */
    unreadable: z.number().int().nonnegative(),
    /** Proofs kept without an address, which a search by address cannot find. Zero for a search by order. */
    withoutAddress: z.number().int().nonnegative(),
  })
  .strict();
export type CommunicationConsentProofLookupResult = z.infer<typeof communicationConsentProofLookupResultSchema>;

export const communicationConsentProofLookupResponseSchema = z
  .object({ data: communicationConsentProofLookupResultSchema })
  .strict();

/** `GET /api/v1/admin/communication-consent-proofs/search-options`: which searches this instance can answer. */
export const communicationConsentProofSearchOptionsResponseSchema = z
  .object({ data: z.object({ byAddress: z.boolean(), byOrder: z.boolean() }).strict() })
  .strict();
export type CommunicationConsentProofSearchOptions = z.infer<
  typeof communicationConsentProofSearchOptionsResponseSchema
>['data'];

// --- ports ---------------------------------------------------------------------

/**
 * Issue #3755 — one consent handed to the proof archive (`consentProofArchivePort`, owned by
 * `customer_accounts`, declared in its `./ports` subpath because it takes the caller's `EntityManager`).
 */
export interface CommunicationConsentProofRecord {
  readonly kind: CommunicationConsentProofKind;
  /** The consent's own id, which the proof keeps as its id: archiving it a second time writes nothing. */
  readonly proofId: string;
  /** The purpose of an account's consent, or a newsletter consent's code. */
  readonly consentCode: string;
  /** A newsletter consent's type; `null` for an account's consent. */
  readonly consentType: string | null;
  /** The wording as it was shown, as plain text. */
  readonly text: string;
  /** The same wording as rich text, where it was rich; `null` otherwise. */
  readonly textRich: InlineRichText | null;
  readonly grantedAt: Date;
  /** When a double opt-in was confirmed; `null` without one. */
  readonly confirmedAt: Date | null;
  readonly source: CommunicationConsentProofSource;
  /** The language the wording was shown in, at most {@link COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH} characters. */
  readonly language: string;
  /** The sales channel it was given on; `null` when that was not recorded. */
  readonly salesChannelId: string | null;
  /** The sender's legal name, the notice under the text and the privacy policy's address; `null` when not recorded. */
  readonly senderName: string | null;
  readonly notice: string | null;
  readonly privacyPolicyUrl: string | null;
  readonly endedAt: Date;
  readonly ending: CommunicationConsentProofEnding;
  /** When the last e-mail went out under the consent; `null` while none had. */
  readonly lastEmailAt: Date | null;
  /** The e-mail address the consent was given for. Kept only encrypted, and never answered by a lookup. */
  readonly address: string;
  /**
   * The order the consent was given with; `null` with none. Never a customer: a proof names no account, so
   * that it cannot tie an anonymised account to its address again.
   */
  readonly reference: { readonly kind: 'order'; readonly id: string } | null;
}

/** Why some consents handed to the archive were not kept. */
export type CommunicationConsentProofNotArchivedReason = 'no_encryption_key' | 'encryption_key_unusable';

/** What one call of `consentProofArchivePort.archive` did. */
export interface CommunicationConsentProofArchiveOutcome {
  /** Proofs written by this call. */
  readonly archived: number;
  /** Proofs that were already in the archive, by their id, and were left as they are. */
  readonly alreadyArchived: number;
  /** Newsletter consents not kept, because no usable encryption key is configured. */
  readonly notArchived: number;
  /** Set whenever {@link notArchived} is not zero. */
  readonly reason: CommunicationConsentProofNotArchivedReason | null;
  /**
   * Every proof of the call that is in the archive now, written by it or before, with the moment from which
   * it is deleted, as stored. A notice that says until when a proof is kept takes it from here and never
   * computes it again.
   */
  readonly proofs: readonly { readonly proofId: string; readonly deleteAfter: Date }[];
  /** The latest of those `deleteAfter`; `null` when none is in the archive. */
  readonly latestDeleteAfter: Date | null;
}

/** Where a consent text is shown. */
export interface CommunicationConsentScope {
  readonly language: string;
  /** The resolved channel of the request the text is shown in. A consent holds on this channel only. */
  readonly salesChannelId: string;
}

/** What a purpose words its text with: the language, the sales channel and who sends from it. */
export interface CommunicationConsentTextScope extends CommunicationConsentScope {
  /** The sender's full legal name on that channel. The text has to contain it. */
  readonly senderName: string;
  /** The channel's name, in `language` where it has one. */
  readonly shopName: string;
}

/** One reason to send e-mail that a customer has to agree to, declared by the module that sends it. */
export interface CommunicationConsentPurpose {
  /** `<contributorModuleId>.<snake_case>`; the registry refuses a code without the contributor's prefix. */
  readonly code: string;
  readonly contributorModuleId: string;
  /**
   * The consent text shown to the customer, in `shown.language` on `shown.salesChannelId`, with the
   * deployment's wording. It is asked for when the text is shown and again when the consent is given, so
   * the same scope must answer the same text. The register
   * hashes and stores exactly this string. One that does not contain `shown.senderName`, or is longer than
   * {@link COMMUNICATION_CONSENT_TEXT_MAX_LENGTH}, is not offered.
   */
  resolveText(shown: CommunicationConsentTextScope): Promise<string>;
  /** The purpose's short name for the customer's list: a key of the `scope` module's bundle. */
  readonly labelMessage: { readonly scope: string; readonly key: string };
}

/**
 * Container name: `communicationConsentPurposeRegistry`. Owner: `customer_accounts`.
 *
 * Declare each purpose from a contribution `ctx.onBoot` hook, without a presence probe. The register asks
 * whether the contributor is present at every read of what it declared: it never calls an absent module's
 * `resolveText` and never resolves its label. Stored consents and their withdrawal do not depend on it.
 */
export interface CommunicationConsentPurposeRegistryPort {
  register(purpose: CommunicationConsentPurpose): void;
}

/** What a client renders before the customer decides, on one sales channel. */
export interface CommunicationConsentState {
  readonly purposeCode: string;
  /** Whether the purpose's e-mails may be sent from the channel, under the sender's present legal name. */
  readonly active: boolean;
  /** When the active consent was given; `null` while none is active. */
  readonly grantedAt: Date | null;
  readonly source: CommunicationConsentSource | null;
  /**
   * The current wording for the language and the channel asked for. `null` while nothing can be agreed to:
   * the channel states no sender or no privacy policy, and then no consent is active either, or the
   * deployment's own text does not name the sender, which leaves the consents given before as they are.
   */
  readonly wording: CommunicationConsentWording | null;
}

export interface CommunicationConsentGrantInput {
  readonly customerAccountId: string;
  readonly purposeCode: string;
  readonly source: CommunicationConsentSource;
  /** The language the text was shown in, at most {@link COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH} characters. */
  readonly language: string;
  /** The channel the text was shown on. */
  readonly salesChannelId: string;
  /** The hash of the wording the customer saw. */
  readonly textHash: string;
  /** What the consent was given with, opaque to the register; the caller has checked it. */
  readonly provenance?: { readonly kind: string; readonly id: string } | undefined;
}

/** One account's consent to one purpose on one sales channel. */
export interface CommunicationConsentKey {
  readonly customerAccountId: string;
  readonly purposeCode: string;
  readonly salesChannelId: string;
}

/**
 * Container name: `communicationConsentPort`. Owner: `customer_accounts`, which cannot be switched off.
 *
 * A consent is one account's, to one purpose, on one sales channel: a consent given in one shop never
 * allows an e-mail from another. It counts only while the channel's sender has the legal name it was given
 * to, and while the channel states a sender and a privacy policy at all.
 *
 * The caller decides who may grant: the register checks the purpose and the wording, not the request.
 */
export interface CommunicationConsentPort {
  /** Whether the channel states who sends and where its privacy policy is, without which nothing is offered or sent. */
  offeredOn(salesChannelId: string): Promise<boolean>;
  /**
   * Whether the purpose has a wording a customer could agree to in the language on the channel. `false` where
   * {@link CommunicationConsentState.wording} is `null`, and for a purpose no present module declares. For
   * telling an operator why nobody is asked; it says nothing about the consents given before.
   */
  canBeAgreedTo(purposeCode: string, shown: CommunicationConsentScope): Promise<boolean>;
  /**
   * The account's state for one purpose on the channel. `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` (422)
   * for a purpose nobody declares or whose module is off.
   */
  state(customerAccountId: string, purposeCode: string, shown: CommunicationConsentScope): Promise<CommunicationConsentState>;
  /**
   * Records a grant (Command `communication_consent.grant`) and answers the state after it. The wording is
   * resolved again: a `textHash` that does not match refuses `COMMUNICATION_CONSENT_TEXT_CHANGED` (409)
   * and stores nothing. A grant while one is active writes nothing; one given to the sender's former legal
   * name is ended in its place. Where {@link canBeAgreedTo} is `false` it refuses
   * `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` (422). An account that does not exist or is
   * deleted refuses `CUSTOMER_NOT_FOUND` (404). A session an administrator opened on the customer's
   * behalf refuses `COMMUNICATION_CONSENT_ON_BEHALF_REFUSED` (403): only the customer can agree.
   */
  grant(input: CommunicationConsentGrantInput): Promise<CommunicationConsentState>;
  /**
   * Withdraws the consent on the channel (Command `communication_consent.withdraw`), one given to a former
   * legal name included; writes nothing when there is none. An administrator may do it on the customer's
   * behalf. Never depends on the purpose's module.
   */
  withdraw(consent: CommunicationConsentKey, source: CommunicationConsentWithdrawalSource): Promise<void>;
  /**
   * For senders: which of the accounts may be written to for the purpose from the channel. A deleted account
   * is left out while it can still be restored; its consent applies again after a restore.
   */
  activeAmong(customerAccountIds: readonly string[], purposeCode: string, salesChannelId: string): Promise<ReadonlySet<string>>;
  /**
   * The token of the withdrawal link for the active consent, or `null` when none is active.
   * Derived and never stored: every e-mail about one consent carries the same token, and it withdraws
   * only that consent, not one given later or on another channel. `consentId` is for {@link emailSent}.
   */
  withdrawalToken(consent: CommunicationConsentKey): Promise<{ readonly token: string; readonly consentId: string } | null>;
  /**
   * For senders: an e-mail went out under the consent {@link withdrawalToken} named. The register keeps the
   * time of the last one with the proof, also when the consent has ended meanwhile; it cannot be found out
   * later. Writes nothing when the account has been anonymised meanwhile.
   */
  emailSent(consentId: string): Promise<void>;
  /**
   * For an administrator: every consent the account has given, withdrawn ones included, newest first. The
   * names are in `language`. Empty for an account the caller may not see, and for an anonymised one, whose
   * consents moved to the proof archive. Never depends on the purpose's module.
   */
  history(customerAccountId: string, language: string): Promise<readonly CommunicationConsentRecord[]>;
  /**
   * How an account's consents are kept once it is anonymised (issue #3755): for how long, by the period the
   * proof archive dates its deletions with, and whether with the address. The same for every account. `null`
   * while the period cannot be read: then say nothing about it.
   */
  proofKeeping(): Promise<CommunicationConsentProofKeeping | null>;
}
