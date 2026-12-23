import { z } from 'zod';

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
export const communicationConsentWithdrawalSourceSchema = z.enum(['email_link', 'account']);
/**
 * How a consent was withdrawn.
 *
 * @extensible unknown values: treat the consent as withdrawn and show no source label.
 */
export type CommunicationConsentWithdrawalSource = z.infer<typeof communicationConsentWithdrawalSourceSchema>;
export const COMMUNICATION_CONSENT_WITHDRAWAL_SOURCES = communicationConsentWithdrawalSourceSchema.options;

/** The longest consent text the register stores; a longer one is not offered. */
export const COMMUNICATION_CONSENT_TEXT_MAX_LENGTH = 2_000;

/** The longest language tag BCP 47 asks an implementation to hold; a grant with a longer one is refused. */
export const COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH = 35;

/** SHA-256 of the text exactly as shown, as lowercase hexadecimal. */
export const communicationConsentTextHashSchema = z.string().length(64).regex(/^[0-9a-f]{64}$/);

/** No withdrawal token is longer; a longer one is refused before it is opened. */
export const COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH = 512;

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

/** One active consent of the signed-in customer. */
export const myCommunicationConsentSchema = z
  .object({
    purposeCode: z.string(),
    /** The purpose's short name, or `null` while the module that declares it is not available. */
    label: z.string().nullable(),
    grantedAt: z.iso.datetime(),
    source: communicationConsentSourceSchema,
    /** The text the customer agreed to, as it was shown then. */
    text: z.string(),
  })
  .strict();
export type MyCommunicationConsent = z.infer<typeof myCommunicationConsentSchema>;

export const myCommunicationConsentsSchema = z
  .object({
    consents: z.array(myCommunicationConsentSchema),
    /** Whether any module that asks for such a consent is available. */
    offered: z.boolean(),
  })
  .strict();
export type MyCommunicationConsents = z.infer<typeof myCommunicationConsentsSchema>;

/** `GET /api/v1/me/communication-consents`. */
export const myCommunicationConsentsResponseSchema = z.object({ data: myCommunicationConsentsSchema }).strict();

// --- ports ---------------------------------------------------------------------

/** Where a consent text is shown: a purpose may word it by language and by sales channel. */
export interface CommunicationConsentTextScope {
  readonly language: string;
  /** The resolved channel of the request the text is shown in. */
  readonly salesChannelId: string;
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
   * hashes and stores exactly this string; an empty one, or one longer than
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

/** What a client renders before the customer decides. */
export interface CommunicationConsentState {
  readonly purposeCode: string;
  readonly active: boolean;
  /** When the active consent was given; `null` while none is active. */
  readonly grantedAt: Date | null;
  readonly source: CommunicationConsentSource | null;
  /** The current text for the language and the channel asked for, and its hash, which a grant echoes back. */
  readonly text: string;
  readonly textHash: string;
}

export interface CommunicationConsentGrantInput {
  readonly customerAccountId: string;
  readonly purposeCode: string;
  readonly source: CommunicationConsentSource;
  /** The language the text was shown in, at most {@link COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH} characters. */
  readonly language: string;
  /** The channel the text was shown on. */
  readonly salesChannelId: string;
  /** The hash of the text the customer saw. */
  readonly textHash: string;
  /** What the consent was given with, opaque to the register; the caller has checked it. */
  readonly provenance?: { readonly kind: string; readonly id: string } | undefined;
}

/**
 * Container name: `communicationConsentPort`. Owner: `customer_accounts`, which cannot be switched off.
 *
 * The caller decides who may grant: the register checks the purpose and the text, not the request.
 */
export interface CommunicationConsentPort {
  /**
   * The account's state for one purpose. `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` (422) for a purpose
   * nobody declares or whose module is off.
   */
  state(customerAccountId: string, purposeCode: string, shown: CommunicationConsentTextScope): Promise<CommunicationConsentState>;
  /**
   * Records a grant (Command `communication_consent.grant`) and answers the state after it. The text is
   * resolved again: a `textHash` that does not match refuses `COMMUNICATION_CONSENT_TEXT_CHANGED` (409)
   * and stores nothing. A grant while one is active writes nothing. An account that does not exist or is
   * deleted refuses `CUSTOMER_NOT_FOUND` (404). A session an administrator opened on the customer's
   * behalf refuses `COMMUNICATION_CONSENT_ON_BEHALF_REFUSED` (403): only the customer can agree.
   */
  grant(input: CommunicationConsentGrantInput): Promise<CommunicationConsentState>;
  /**
   * Withdraws the active consent (Command `communication_consent.withdraw`); writes nothing when none is
   * active. An administrator may do it on the customer's behalf. Never depends on the purpose's module.
   */
  withdraw(
    customerAccountId: string,
    purposeCode: string,
    source: CommunicationConsentWithdrawalSource,
  ): Promise<void>;
  /**
   * For senders: which of the accounts hold an active consent for the purpose. A deleted account is left
   * out while it can still be restored; its consent applies again after a restore.
   */
  activeAmong(customerAccountIds: readonly string[], purposeCode: string): Promise<ReadonlySet<string>>;
  /**
   * The token of the withdrawal link for the account's active consent, or `null` when none is active.
   * Derived and never stored: every e-mail about one consent carries the same token, and it withdraws
   * only that consent, not one given later.
   */
  withdrawalToken(customerAccountId: string, purposeCode: string): Promise<{ readonly token: string } | null>;
}
