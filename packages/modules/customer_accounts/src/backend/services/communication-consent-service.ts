import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  COMMUNICATION_CONSENT_LANGUAGE_MAX_LENGTH,
  COMMUNICATION_CONSENT_TEXT_MAX_LENGTH,
  ERROR_CODES,
  communicationConsentWithdrawBodySchema,
  type CommunicationConsentGrantInput,
  type CommunicationConsentPort,
  type CommunicationConsentPurpose,
  type CommunicationConsentState,
  type CommunicationConsentTextScope,
  type CommunicationConsentWithdrawalSource,
  type MyCommunicationConsents,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  makeGrantCommunicationConsentCommand,
  makeWithdrawCommunicationConsentCommand,
} from '../commands/communication-consent.commands.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import type { CommunicationConsentPurposeRegistry } from './communication-consent-purpose-registry.js';
import type { ConsentWithdrawalLinks } from './consent-withdrawal-links.js';

/**
 * The communication-consent register (`specs/215-product-reviews/contracts/communication-consents.md`):
 * the port other modules use, the customer's own list, and the anonymous withdrawal link.
 *
 * Granting and reading a purpose's state need the module that declares it; listing, withdrawing and
 * {@link activeAmong} read the stored rows only, so they answer the same while that module is off.
 */

/** Whether a link can be used, or which of the three ways it cannot. A refusal logs this and no more. */
export type ConsentLinkVerdict = 'usable' | 'unreadable' | 'not_opened' | 'superseded';

/** The register is reached by the link alone, whoever is signed in, if anybody is. */
const LINK_SCOPE_REASON = 'customer_accounts: consent named by a withdrawal link';

export interface CommunicationConsentServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => CommandBus;
  readonly purposes: CommunicationConsentPurposeRegistry;
  readonly links: ConsentWithdrawalLinks;
  /** A message of another module's bundle, in the reader's language. */
  readonly translate: (moduleId: string, key: string, language: string) => Promise<string>;
}

interface OfferedText {
  readonly text: string;
  readonly textHash: string;
}

export class CommunicationConsentService implements CommunicationConsentPort {
  constructor(private readonly deps: CommunicationConsentServiceDeps) {}

  async state(customerAccountId: string, purposeCode: string, shown: CommunicationConsentTextScope): Promise<CommunicationConsentState> {
    const offered = await this.offeredText(purposeCode, shown);
    return stateOf(purposeCode, offered, await this.activeOf(customerAccountId, purposeCode));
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
    const offered = await this.offeredText(input.purposeCode, { language: input.language, salesChannelId: input.salesChannelId });
    if (offered.textHash !== input.textHash) {
      throw new HttpError(
        409,
        ERROR_CODES.COMMUNICATION_CONSENT_TEXT_CHANGED,
        'The consent text has changed since it was shown. Read the current text and agree again.',
      );
    }
    const row = await this.deps
      .commandBus()
      .run(makeGrantCommunicationConsentCommand(randomUUID(), { ...input, text: offered.text }));
    return stateOf(input.purposeCode, offered, row);
  }

  async withdraw(
    customerAccountId: string,
    purposeCode: string,
    source: CommunicationConsentWithdrawalSource,
  ): Promise<void> {
    const active = await this.activeOf(customerAccountId, purposeCode);
    if (active) await this.deps.commandBus().run(makeWithdrawCommunicationConsentCommand(active.id, source));
  }

  async activeAmong(customerAccountIds: readonly string[], purposeCode: string): Promise<ReadonlySet<string>> {
    if (customerAccountIds.length === 0) return new Set();
    const rows = await this.deps
      .emFactory()
      .find(
        CustomerCommunicationConsent,
        { customerAccountId: { $in: [...customerAccountIds] }, purposeCode, withdrawnAt: null },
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

  async withdrawalToken(customerAccountId: string, purposeCode: string): Promise<{ readonly token: string } | null> {
    const active = await this.activeOf(customerAccountId, purposeCode);
    return active ? { token: this.deps.links.token(active.id) } : null;
  }

  /** The customer's active consents, newest first, each with the text it was given to. */
  async listOwn(customerAccountId: string, language: string): Promise<MyCommunicationConsents> {
    const rows = await this.deps
      .emFactory()
      .find(CustomerCommunicationConsent, { customerAccountId, withdrawnAt: null }, { orderBy: { grantedAt: 'desc', id: 'asc' } });
    const consents = await Promise.all(
      rows.map(async (row) => {
        const label = this.deps.purposes.available(row.purposeCode)?.labelMessage;
        return {
          purposeCode: row.purposeCode,
          label: label ? await this.labelOf(label, language) : null,
          grantedAt: row.grantedAt.toISOString(),
          source: row.source,
          text: row.text,
        };
      }),
    );
    return { consents, offered: this.deps.purposes.offered() };
  }

  /** One unreadable name must not take the list, and with it the way to withdraw, from the customer. */
  private async labelOf(label: CommunicationConsentPurpose['labelMessage'], language: string): Promise<string | null> {
    try {
      return await this.deps.translate(label.scope, label.key, language);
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
      const later = await this.activeOf(row.customerAccountId, row.purposeCode);
      return { verdict: later ? ('superseded' as const) : ('usable' as const), activeId: null };
    });
  }

  private activeOf(customerAccountId: string, purposeCode: string): Promise<CustomerCommunicationConsent | null> {
    return this.deps
      .emFactory()
      .findOne(CustomerCommunicationConsent, { customerAccountId, purposeCode, withdrawnAt: null });
  }

  /** The text a customer can agree to now; refuses a purpose no present module declares. */
  private async offeredText(purposeCode: string, shown: CommunicationConsentTextScope): Promise<OfferedText> {
    const text = await this.deps.purposes.available(purposeCode)?.resolveText(shown);
    if (text === undefined || text.trim() === '' || text.length > COMMUNICATION_CONSENT_TEXT_MAX_LENGTH) {
      throw new HttpError(
        422,
        ERROR_CODES.COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE,
        'This consent cannot be given at the moment.',
      );
    }
    return { text, textHash: createHash('sha256').update(text, 'utf8').digest('hex') };
  }
}

function stateOf(
  purposeCode: string,
  offered: OfferedText,
  active: CustomerCommunicationConsent | null,
): CommunicationConsentState {
  return {
    purposeCode,
    active: active !== null,
    grantedAt: active?.grantedAt ?? null,
    source: active?.source ?? null,
    ...offered,
  };
}
