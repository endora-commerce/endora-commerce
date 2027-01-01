import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH,
  COMMUNICATION_CONSENT_TEXT_MAX_LENGTH,
  ERROR_CODES,
  communicationConsentWithdrawBodySchema,
  isUuidShape,
  translationLanguageOf,
  type CommunicationConsentGrantInput,
  type CommunicationConsentKey,
  type CommunicationConsentPort,
  type CommunicationConsentProofKeeping,
  type CommunicationConsentPurpose,
  type CommunicationConsentRecord,
  type CommunicationConsentScope,
  type CommunicationConsentState,
  type CommunicationConsentWithdrawalSource,
  type CommunicationConsentWording,
  type MyCommunicationConsents,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  makeGrantCommunicationConsentCommand,
  makeRecordConsentEmailCommand,
  makeWithdrawCommunicationConsentCommand,
} from '../commands/communication-consent.commands.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import type { CommunicationConsentPurposeRegistry } from './communication-consent-purpose-registry.js';
import type { CommunicationConsentSender, CommunicationConsentSenders } from './communication-consent-sender.js';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { consentProofKeeping, type ConsentProofRetentionYears } from './consent-proof-retention.js';
import type { ConsentWithdrawalLinks } from './consent-withdrawal-links.js';

/**
 * The communication-consent register (`specs/215-product-reviews/contracts/communication-consents.md`):
 * the port other modules use, the customer's own list, and the anonymous withdrawal link.
 *
 * A consent holds on one sales channel, and counts only while the channel's sender still has the legal name
 * it was given to. Nothing is written when that name changes, so a name put back brings its consents back.
 *
 * Granting and reading a purpose's state need the module that declares it; listing, withdrawing and
 * {@link activeAmong} never ask for it, so they answer the same while that module is off.
 */

/** Whether a link can be used, or which of the three ways it cannot. A refusal logs this and no more. */
export type ConsentLinkVerdict = 'usable' | 'unreadable' | 'not_opened' | 'superseded';

/** The register is reached by the link alone, whoever is signed in, if anybody is. */
const LINK_SCOPE_REASON = 'customer_accounts: consent named by a withdrawal link';

/**
 * An administrator limited to some organizations sees no `@CustomerScoped` row without an organization
 * column. {@link CommunicationConsentService.history} asks first whether the account is in their reach.
 */
const HISTORY_SCOPE_REASON = 'customer_accounts: consents of an account the caller may see';

export interface CommunicationConsentServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => CommandBus;
  readonly purposes: CommunicationConsentPurposeRegistry;
  readonly senders: Pick<CommunicationConsentSenders, 'of' | 'shopNameOf'>;
  readonly links: ConsentWithdrawalLinks;
  /** A message of another module's bundle, in the reader's language. */
  readonly translate: (moduleId: string, key: string, language: string) => Promise<string>;
  /** The proof archive's key, read per use: whether a proof keeps the address (issue #3755). */
  readonly proofAddressCodec: () => ConsentProofAddressCodec | null;
  /** For how many years a proof is kept (issue #3938). */
  readonly proofRetentionYears: ConsentProofRetentionYears;
}

interface OfferedWording extends CommunicationConsentWording {
  readonly senderName: string;
}

/** The text under the box, in this module's bundle. `{company}` stands for the sender's legal name. */
const NOTICE = { moduleId: 'customer_accounts', key: 'communicationConsents.notice' } as const;

/** The hash of everything the customer was shown. JSON keeps the three parts apart. */
export function consentWordingHash({ text, notice, privacyPolicyUrl }: Omit<CommunicationConsentWording, 'textHash'>): string {
  return createHash('sha256').update(JSON.stringify([text, notice, privacyPolicyUrl]), 'utf8').digest('hex');
}

export class CommunicationConsentService implements CommunicationConsentPort {
  constructor(private readonly deps: CommunicationConsentServiceDeps) {}

  async offeredOn(salesChannelId: string): Promise<boolean> {
    return (await this.deps.senders.of(salesChannelId)) !== null;
  }

  async canBeAgreedTo(purposeCode: string, shown: CommunicationConsentScope): Promise<boolean> {
    const purpose = this.deps.purposes.available(purposeCode);
    const sender = await this.deps.senders.of(shown.salesChannelId);
    return purpose !== null && sender !== null && (await this.wordingOf(purpose, sender, shown)) !== null;
  }

  async state(customerAccountId: string, purposeCode: string, shown: CommunicationConsentScope): Promise<CommunicationConsentState> {
    const purpose = this.purposeOf(purposeCode);
    const sender = await this.deps.senders.of(shown.salesChannelId);
    if (sender === null) return stateOf(purposeCode, null, null);
    const key = { customerAccountId, purposeCode, salesChannelId: shown.salesChannelId };
    return stateOf(purposeCode, await this.wordingOf(purpose, sender, shown), await this.countingOf(key, sender));
  }

  async grant(input: CommunicationConsentGrantInput): Promise<CommunicationConsentState> {
    if (getTenantContext()?.impersonation) {
      throw new HttpError(
        403,
        ERROR_CODES.COMMUNICATION_CONSENT_ON_BEHALF_REFUSED,
        'Only the customer can give this consent. It cannot be given from a session opened on their behalf.',
      );
    }
    if (input.language.length > COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The language of the consent is not a language tag.');
    }
    const purpose = this.purposeOf(input.purposeCode);
    const sender = await this.deps.senders.of(input.salesChannelId);
    if (sender === null) throw unavailable();
    const offered = await this.wordingOf(purpose, sender, input);
    if (offered === null) throw unavailable();
    if (offered.textHash !== input.textHash) {
      throw new HttpError(
        409,
        ERROR_CODES.COMMUNICATION_CONSENT_TEXT_CHANGED,
        'The consent text has changed since it was shown. Read the current text and agree again.',
      );
    }
    const row = await this.deps
      .commandBus()
      .run(makeGrantCommunicationConsentCommand(randomUUID(), { ...input, ...offered }));
    return stateOf(input.purposeCode, offered, row);
  }

  async withdraw(consent: CommunicationConsentKey, source: CommunicationConsentWithdrawalSource): Promise<void> {
    const active = await this.unwithdrawnOf(consent);
    if (active) await this.deps.commandBus().run(makeWithdrawCommunicationConsentCommand(active.id, source));
  }

  /**
   * *Withdraw* on one row of the customer's own list. Whether there is such a consent of theirs; one that
   * has ended already is, and nothing is written.
   */
  async withdrawOwn(customerAccountId: string, consentId: string): Promise<boolean> {
    if (!isUuidShape(consentId)) return false;
    const row = await this.deps.emFactory().findOne(CustomerCommunicationConsent, { id: consentId, customerAccountId });
    if (row === null) return false;
    if (!row.withdrawnAt) await this.deps.commandBus().run(makeWithdrawCommunicationConsentCommand(row.id, 'account'));
    return true;
  }

  async activeAmong(customerAccountIds: readonly string[], purposeCode: string, salesChannelId: string): Promise<ReadonlySet<string>> {
    if (customerAccountIds.length === 0) return new Set();
    const sender = await this.deps.senders.of(salesChannelId);
    if (sender === null) return new Set();
    const rows = await this.deps
      .emFactory()
      .find(
        CustomerCommunicationConsent,
        {
          customerAccountId: { $in: [...customerAccountIds] },
          purposeCode,
          salesChannelId,
          senderName: sender.senderName,
          withdrawnAt: null,
        },
        { fields: ['customerAccountId'] },
      );
    if (rows.length === 0) return new Set();
    const accounts = await this.deps
      .emFactory()
      .find(
        CustomerAccount,
        { id: { $in: rows.map((row) => row.customerAccountId) }, deletedAt: null, anonymizedAt: null },
        { fields: ['id'] },
      );
    return new Set(accounts.map((account) => account.id));
  }

  async withdrawalToken(consent: CommunicationConsentKey): Promise<{ readonly token: string; readonly consentId: string } | null> {
    const active = await this.activeOf(consent);
    return active ? { token: this.deps.links.token(active.id), consentId: active.id } : null;
  }

  async emailSent(consentId: string): Promise<void> {
    await this.deps.commandBus().run(makeRecordConsentEmailCommand(consentId));
  }

  /**
   * The customer's consents that are not withdrawn, newest first, each with the text it was given to. One
   * given to the sender's former legal name is among them: that name may be put back.
   */
  async listOwn(customerAccountId: string, language: string): Promise<MyCommunicationConsents> {
    const rows = await this.deps
      .emFactory()
      .find(CustomerCommunicationConsent, { customerAccountId, withdrawnAt: null }, { orderBy: { grantedAt: 'desc', id: 'asc' } });
    const consents = await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        purposeCode: row.purposeCode,
        ...(await this.namesOf(row, language)),
        grantedAt: row.grantedAt.toISOString(),
        source: row.source,
        text: row.text,
      })),
    );
    const proofKeeping = await this.proofKeeping();
    return { consents, offered: this.deps.purposes.offered(), ...(proofKeeping ? { proofKeeping } : {}) };
  }

  proofKeeping(): Promise<CommunicationConsentProofKeeping | null> {
    return consentProofKeeping(this.deps.proofAddressCodec, this.deps.proofRetentionYears);
  }

  async history(customerAccountId: string, language: string): Promise<readonly CommunicationConsentRecord[]> {
    // The tenant filter of the account answers whether the caller may see it.
    if (!isUuidShape(customerAccountId)) return [];
    if ((await this.deps.emFactory().count(CustomerAccount, { id: customerAccountId })) === 0) return [];
    const rows = await withSystemScope(HISTORY_SCOPE_REASON, () =>
      this.deps
        .emFactory()
        .find(CustomerCommunicationConsent, { customerAccountId }, { orderBy: { grantedAt: 'desc', id: 'asc' } }),
    );
    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        purposeCode: row.purposeCode,
        ...(await this.namesOf(row, language)),
        grantedAt: row.grantedAt.toISOString(),
        source: row.source,
        salesChannelId: row.salesChannelId,
        language: row.language,
        text: row.text,
        notice: row.notice,
        senderName: row.senderName,
        privacyPolicyUrl: row.privacyPolicyUrl,
        withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
        withdrawalSource: row.withdrawalSource ?? null,
        lastEmailAt: row.lastEmailAt?.toISOString() ?? null,
      })),
    );
  }

  /** The present names of the shop and the purpose; the purpose has none while its module is off. */
  async namesOf(
    row: Pick<CustomerCommunicationConsent, 'purposeCode' | 'salesChannelId'>,
    language: string,
  ): Promise<{ shopName: string | null; label: string | null }> {
    const label = this.deps.purposes.available(row.purposeCode)?.labelMessage;
    return {
      shopName: await this.deps.senders.shopNameOf(row.salesChannelId, language),
      label: label ? await this.labelOf(label, language) : null,
    };
  }

  /** One unreadable name must not take the list, and with it the way to withdraw, from the customer. */
  private async labelOf(label: CommunicationConsentPurpose['labelMessage'], language: string): Promise<string | null> {
    try {
      return await this.deps.translate(label.scope, label.key, translationLanguageOf(language) ?? 'en');
    } catch {
      return null;
    }
  }

  /** What {@link withdrawByLink} would answer for this request body; writes nothing. */
  async checkLink(body: unknown): Promise<ConsentLinkVerdict> {
    return (await this.resolveLink(body)).verdict;
  }

  /**
   * Withdraws the consent the link was sent for. A consent already withdrawn, or gone with its account,
   * answers `usable` too and writes nothing: no e-mail will be sent, so the confirmation is true.
   */
  async withdrawByLink(body: unknown): Promise<ConsentLinkVerdict> {
    const { verdict, activeId } = await this.resolveLink(body);
    if (activeId !== null) {
      await withSystemScope(LINK_SCOPE_REASON, () =>
        this.deps.commandBus().run(makeWithdrawCommunicationConsentCommand(activeId, 'email_link')),
      );
    }
    return verdict;
  }

  /**
   * The seal is opened before anything is read, so only the holder of a genuine link reaches a row. A
   * link names one consent: when that one was withdrawn and the customer has agreed again since, it
   * neither ends the new consent nor claims that nothing is active.
   */
  private async resolveLink(body: unknown): Promise<{ verdict: ConsentLinkVerdict; activeId: string | null }> {
    const parsed = communicationConsentWithdrawBodySchema.safeParse(body);
    if (!parsed.success) return { verdict: 'unreadable', activeId: null };
    const consentId = this.deps.links.open(parsed.data.token);
    if (consentId === null) return { verdict: 'not_opened', activeId: null };
    return withSystemScope(LINK_SCOPE_REASON, async () => {
      const row = await this.deps.emFactory().findOne(CustomerCommunicationConsent, { id: consentId });
      if (row === null) return { verdict: 'usable' as const, activeId: null };
      if (!row.withdrawnAt) return { verdict: 'usable' as const, activeId: row.id };
      const later = await this.unwithdrawnOf(row);
      return { verdict: later ? ('superseded' as const) : ('usable' as const), activeId: null };
    });
  }

  /** The consent that allows an e-mail now. */
  private async activeOf(consent: CommunicationConsentKey): Promise<CustomerCommunicationConsent | null> {
    const sender = await this.deps.senders.of(consent.salesChannelId);
    return sender === null ? null : this.countingOf(consent, sender);
  }

  private async countingOf(consent: CommunicationConsentKey, sender: CommunicationConsentSender): Promise<CustomerCommunicationConsent | null> {
    const row = await this.unwithdrawnOf(consent);
    return row?.senderName === sender.senderName ? row : null;
  }

  /** The one row that is not withdrawn, whatever legal name it was given to. */
  private unwithdrawnOf({ customerAccountId, purposeCode, salesChannelId }: CommunicationConsentKey): Promise<CustomerCommunicationConsent | null> {
    return this.deps
      .emFactory()
      .findOne(CustomerCommunicationConsent, { customerAccountId, purposeCode, salesChannelId, withdrawnAt: null });
  }

  /** Refuses a purpose no present module declares. */
  private purposeOf(purposeCode: string): CommunicationConsentPurpose {
    const purpose = this.deps.purposes.available(purposeCode);
    if (purpose === null) throw unavailable();
    return purpose;
  }

  /** What a customer can agree to now, or `null`: a text a deployment reworded so that it names no sender is not offered. */
  private async wordingOf(
    purpose: CommunicationConsentPurpose,
    sender: CommunicationConsentSender,
    { language, salesChannelId }: CommunicationConsentScope,
  ): Promise<OfferedWording | null> {
    const { senderName, privacyPolicyUrl } = sender;
    const [text, noticeTemplate] = await Promise.all([
      purpose.resolveText({ language, salesChannelId, senderName, shopName: sender.shopName(language) }),
      this.deps.translate(NOTICE.moduleId, NOTICE.key, translationLanguageOf(language) ?? 'en'),
    ]);
    const notice = noticeTemplate.replaceAll('{company}', () => senderName);
    for (const part of [text, notice]) {
      if (!part.includes(senderName) || part.length > COMMUNICATION_CONSENT_TEXT_MAX_LENGTH) return null;
    }
    return { senderName, text, notice, privacyPolicyUrl, textHash: consentWordingHash({ text, notice, privacyPolicyUrl }) };
  }
}

function unavailable(): HttpError {
  return new HttpError(422, ERROR_CODES.COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE, 'This consent cannot be given at the moment.');
}

function stateOf(
  purposeCode: string,
  offered: OfferedWording | null,
  active: CustomerCommunicationConsent | null,
): CommunicationConsentState {
  return {
    purposeCode,
    active: active !== null,
    grantedAt: active?.grantedAt ?? null,
    source: active?.source ?? null,
    wording: offered && {
      text: offered.text,
      notice: offered.notice,
      privacyPolicyUrl: offered.privacyPolicyUrl,
      textHash: offered.textHash,
    },
  };
}
