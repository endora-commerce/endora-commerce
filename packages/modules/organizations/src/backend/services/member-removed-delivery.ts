import type { EntityManager } from '@mikro-orm/postgresql';
import {
  accountMessageLanguage,
  type ChannelUrlFacts,
  type CustomerAccountReadPort,
  type RunningNewsletterSubscription,
} from '@endora-commerce/contracts';
import { MEMBER_REMOVED_EMAIL_CODE } from '../email-templates/member-removed-defaults.js';
import { Organization } from '../entities/organization.entity.js';
import type { OrgTemplateEmail } from './org-template-email.js';

/** What a removal queues: ids, never an address or a link. */
export interface MemberRemovedJob {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

export interface MemberRemovedDeliveryDeps {
  readonly emFactory: () => EntityManager;
  /** `customer_accounts`' port, resolved per call. */
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  /** The channel of an Organization, else the default one. */
  readonly organizationChannelId: (organizationId: string) => Promise<string>;
  readonly channelById: (salesChannelId: string) => Promise<ChannelUrlFacts | null>;
  /** The account's running newsletter subscription; `null`: none, or the newsletter is off. */
  readonly newsletterOf: (
    account: { readonly id: string; readonly email: string },
    language: string,
  ) => Promise<RunningNewsletterSubscription | null>;
  readonly templateEmail: OrgTemplateEmail;
}

export type MemberRemovedDeliveryOutcome = 'handled' | 'nobody_to_tell' | 'no_template';

/**
 * Tells a person that their access to a company has ended (issue #3115).
 *
 * Only an address the account has verified is told: an address nobody proved may be a stranger's.
 * An account that is back in the company by now, because an operator restored it, is told nothing.
 *
 * There is no in-code version to fall back to: the operator switches this e-mail on and off with
 * its template, so where there is no template there is no e-mail.
 */
export class MemberRemovedDelivery {
  constructor(private readonly deps: MemberRemovedDeliveryDeps) {}

  /** One run of one job. A failure throws, and the queue tries again. */
  async deliver(job: MemberRemovedJob): Promise<MemberRemovedDeliveryOutcome> {
    const account = await this.deps.accounts().findById(job.customerAccountId);
    if (!account || account.anonymizedAt || !account.emailVerifiedAt) return 'nobody_to_tell';
    const accountClosed = account.deletedAt !== null;
    if (!accountClosed && account.organizationId === job.organizationId) return 'nobody_to_tell';
    const organization = await this.deps.emFactory().findOne(Organization, { id: job.organizationId });
    if (!organization) return 'nobody_to_tell';

    const salesChannelId = await this.deps.organizationChannelId(job.organizationId);
    const language = accountMessageLanguage(await this.deps.channelById(salesChannelId), account.preferredLanguage);
    const newsletter = await this.deps.newsletterOf(account, language);
    const handled = await this.deps.templateEmail.trySend({
      code: MEMBER_REMOVED_EMAIL_CODE,
      to: account.email,
      // One id for one removal; a later removal of a restored member has another. It drops nothing
      // over SMTP: a job that comes again after the e-mail went out, because its record could not
      // be written, sends it once more, with the same id.
      messageId: `${MEMBER_REMOVED_EMAIL_CODE}:${account.id}:${account.deletedAt?.getTime() ?? job.organizationId}`,
      variables: {
        organizationName: organization.name,
        accountClosed,
        newsletterEmail: newsletter?.email ?? '',
        unsubscribeUrl: newsletter?.unsubscribeUrl ?? '',
      },
      meta: { customerAccountId: account.id },
      salesChannelId,
      language,
    });
    return handled ? 'handled' : 'no_template';
  }
}
