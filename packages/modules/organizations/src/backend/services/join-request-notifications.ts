import type { EntityManager } from '@mikro-orm/postgresql';
import { accountMessageLanguage } from '@endora-commerce/contracts';
import type {
  AdminNotificationRecordPort,
  ChannelUrlFacts,
  CustomerAccountReadPort,
  CustomerAccountRecord,
  CustomerNotificationRecordPort,
  OrganizationJoinRequestOutbox,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import {
  JOIN_REQUEST_APPROVED_EMAIL_CODE,
  JOIN_REQUEST_EXPIRED_EMAIL_CODE,
  JOIN_REQUEST_RECEIVED_EMAIL_CODE,
  JOIN_REQUEST_REJECTED_EMAIL_CODE,
} from '../email-templates/join-request-defaults.js';
import { expiryDay } from '../email-templates/expiry-day.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';

/** Where a company administrator reviews members, storefront-relative (no locale prefix). */
export const JOIN_REQUEST_REVIEW_PATH = '/organization/members';
/** Where the registrant lands, storefront-relative. */
export const JOIN_REQUEST_ACCOUNT_PATH = '/account';

export interface JoinRequestNotificationDeps {
  readonly emFactory: () => EntityManager;
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findById' | 'listByOrganization'>;
  /** The target's *Administrator* role id. */
  readonly administratorRoleId: (organizationId: string) => Promise<string>;
  /** `transactional_emails`' late-bound sender; `undefined` until announced. */
  readonly sender: () => TransactionalEmailSender | undefined;
  /** The store of a channel, or the default store for `null`: a recipient's language counts while it offers it. */
  readonly channelOf: (salesChannelId: string | null) => Promise<Pick<ChannelUrlFacts, 'languages' | 'defaultLanguage'> | null>;
  /** The storefront origin of a channel, without a trailing slash. */
  readonly storefrontOrigin: (salesChannelId: string | null) => Promise<string>;
  /** The time zone a channel writes its dates in (issue #2991). */
  readonly timeZone: (salesChannelId: string | null) => Promise<string>;
  /** The storefront notification centre, `null` while `customer_notifications` is absent. */
  readonly centre: () => CustomerNotificationRecordPort | null;
  /** The admin bell, `null` while `admin_notifications` is absent. */
  readonly bell: () => AdminNotificationRecordPort | null;
  readonly log: (message: string, context: Record<string, unknown>) => void;
}

/** What the outbox row recorded at commit. */
export type CommittedJoinRequest = Pick<OrganizationJoinRequestOutbox, 'state'> & Partial<Pick<OrganizationJoinRequestOutbox, 'routing'>>;

/**
 * `specs/191-membership-join-requests/` `contracts/join-requests.md` §4
 * (research R-17, R-31; FR-053, FR-060 – FR-063, FR-070) — what the join-request
 * Commands' `afterCommit` outbox rows deliver, re-reading the request by id
 * under the caller's system scope:
 *
 * - routed to the company (`submit`, or a port `create` already pending): an
 *   e-mail to each active Administrator of the target, in their language;
 * - routed to the operator: one bell entry;
 * - approved, rejected or expired: an e-mail to the registrant and, where
 *   `customer_notifications` is present, a centre entry. A withdrawal tells
 *   nobody, and a branch's Administrators are never told (R-31).
 *
 * A message that does not go out is logged, never raised: the outbox row is
 * the claim, and a retry would repeat the ones that did. A module switched off
 * underneath is raised, so the row is retried (the `related_payers` precedent).
 */
export class JoinRequestNotifications {
  constructor(private readonly deps: JoinRequestNotificationDeps) {}

  async submitted(requestId: string, committed: CommittedJoinRequest): Promise<void> {
    if (committed.state !== 'pending') return;
    const request = await this.deps.emFactory().findOne(OrganizationJoinRequest, { id: requestId });
    if (!request || request.state !== 'pending') return;
    if (committed.routing === 'operator') return this.#queued(request);
    if (committed.routing !== 'organization_administrators') return;

    const administrator = await this.deps.administratorRoleId(request.organizationId);
    const administrators = (await this.#members(request.organizationId)).filter((m) => m.organizationRoleId === administrator);
    if (administrators.length === 0) return;
    const registrant = await this.deps.accounts().findById(request.customerAccountId);
    const origin = await this.deps.storefrontOrigin(request.salesChannelId ?? null);
    const timeZone = await this.deps.timeZone(request.salesChannelId ?? null);
    await this.#email(JOIN_REQUEST_RECEIVED_EMAIL_CODE, administrators, request, (language) => ({
      requestedName: request.requestedName ?? '',
      taxId: request.requestedTaxId,
      registrantName: registrant ? `${registrant.firstName ?? ''} ${registrant.lastName ?? ''}`.trim() : '',
      registrantEmail: registrant?.email ?? '',
      reviewUrl: `${origin}${JOIN_REQUEST_REVIEW_PATH}`,
      expiresOn: expiryDay(request.expiresAt, language, timeZone),
    }));
  }

  async decided(requestId: string, committed: CommittedJoinRequest): Promise<void> {
    if (committed.state !== 'approved' && committed.state !== 'rejected' && committed.state !== 'expired') return;
    const em = this.deps.emFactory();
    const request = await em.findOne(OrganizationJoinRequest, { id: requestId });
    if (!request || request.state !== committed.state) return;
    const registrant = await this.deps.accounts().findById(request.customerAccountId);
    if (!registrant || registrant.anonymizedAt || registrant.email === '') return;

    if (request.state === 'approved') {
      const target = await em.findOne(Organization, { id: request.organizationId });
      const placementId = request.placementOrganizationId ?? request.organizationId;
      const placement = placementId === request.organizationId ? target : await em.findOne(Organization, { id: placementId });
      const variables = {
        organizationName: placement?.name ?? '',
        // Set only when the placement is a branch: the company it is part of.
        companyName: placementId === request.organizationId ? '' : (target?.name ?? ''),
      };
      await this.#email(JOIN_REQUEST_APPROVED_EMAIL_CODE, [registrant], request, variables);
      await this.#centre(registrant, request, 'approved', variables.organizationName);
      return;
    }
    if (request.state === 'rejected') {
      await this.#email(JOIN_REQUEST_REJECTED_EMAIL_CODE, [registrant], request, {
        requestedName: request.requestedName ?? '',
        reason: request.rejectionReason ?? '',
      });
      await this.#centre(registrant, request, 'rejected', request.requestedName ?? '');
      return;
    }
    await this.#email(JOIN_REQUEST_EXPIRED_EMAIL_CODE, [registrant], request, { requestedName: request.requestedName ?? '' });
    await this.#centre(registrant, request, 'expired', request.requestedName ?? '');
  }

  /** FR-070 — one bell entry for every operator, per request that enters the queue. */
  async #queued(request: OrganizationJoinRequest): Promise<void> {
    const bell = this.deps.bell();
    if (!bell) return;
    await bell.record({
      audience: 'all_admins',
      kind: 'organizations.join_request_queued',
      subjectType: 'organization_join_request',
      subjectId: request.id,
      title: 'A request to join a company waits for an operator decision',
      titleMessage: { scope: 'organizations', key: 'notifications.joinRequestQueued.title' },
      // WP-6 — the operator's queue, opened on this request (`contracts/admin-api.md` §3).
      linkPath: `/organizations/join-requests?request=${request.id}`,
    });
  }

  async #members(organizationId: string): Promise<CustomerAccountRecord[]> {
    const members = await this.deps.accounts().listByOrganization(organizationId, { activeOnly: true });
    return members.filter((m) => !m.blockedAt && !m.anonymizedAt && m.email !== '');
  }

  async #email(
    code: string,
    recipients: readonly CustomerAccountRecord[],
    request: OrganizationJoinRequest,
    variables: Record<string, unknown> | ((language: string) => Record<string, unknown>),
  ): Promise<void> {
    const salesChannelId = request.salesChannelId ?? null;
    const channel = await this.deps.channelOf(salesChannelId);
    for (const recipient of recipients) {
      const sender = this.deps.sender();
      if (!sender) return this.deps.log('[organizations] a join-request e-mail was not sent', { code, reason: 'no_sender' });
      try {
        const language = accountMessageLanguage(channel, recipient.preferredLanguage);
        const outcome = await sender.send({
          code,
          salesChannelId,
          language,
          to: recipient.email,
          messageId: `${code}:${request.id}:${recipient.id}`,
          variables: typeof variables === 'function' ? variables(language) : variables,
          meta: { kind: code, requestId: request.id },
        });
        if (outcome.status !== 'sent') {
          this.deps.log('[organizations] a join-request e-mail was not sent', { code, recipientId: recipient.id, reason: outcome.status });
        }
      } catch (error) {
        if (error instanceof ModuleDisabledError) throw error;
        this.deps.log('[organizations] a join-request e-mail was not sent', {
          code,
          recipientId: recipient.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  async #centre(
    registrant: CustomerAccountRecord,
    request: OrganizationJoinRequest,
    outcome: 'approved' | 'rejected' | 'expired',
    name: string,
  ): Promise<void> {
    const centre = this.deps.centre();
    if (!centre || !registrant.organizationId) return;
    const kind = `organizations.join_request_${outcome}`;
    const titles = {
      approved: `You are now a member of ${name}`,
      rejected: `Your request to join ${name} was rejected`,
      expired: `Your request to join ${name} has expired`,
    } as const;
    const keys = { approved: 'joinRequestApproved', rejected: 'joinRequestRejected', expired: 'joinRequestExpired' } as const;
    await centre.record({
      organizationId: registrant.organizationId,
      customerAccountId: registrant.id,
      salesChannelId: request.salesChannelId ?? null,
      sourceModule: 'organizations',
      // Unique per producer: a redelivered outbox row answers the entry already recorded.
      sourceKey: `${kind}:${request.id}`,
      kind,
      subjectType: 'organization_join_request',
      subjectId: request.id,
      title: titles[outcome],
      titleMessage: { scope: 'organizations', key: `notifications.${keys[outcome]}.title`, params: { name } },
      linkPath: JOIN_REQUEST_ACCOUNT_PATH,
    });
  }
}
