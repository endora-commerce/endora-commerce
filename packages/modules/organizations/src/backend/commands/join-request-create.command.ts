import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  JOIN_REQUEST_NOTE_MAX,
  ORGANIZATION_JOIN_REQUEST_CREATED_EVENT,
  ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
  isUuidShape,
  type CustomerAccountRecord,
  type OrganizationJoinRequestCreatedEvent,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { randomUUID } from 'node:crypto';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { assertWithinJoinRequestLimit, dailyWindowStart } from '../services/join-request-daily-limit.js';
import { joinRequestAuditState } from '../services/organization-audit-state.js';
import {
  JOIN_REQUEST_OBJECT_TYPE,
  cleanText,
  joinRequestHookData,
  joinRequestNotApprovable,
  joinRequestOpen,
  joinRequestOutbox,
  outcomeOf,
  type JoinRequestOutcome,
} from './join-request-support.js';
import { captureRouting, type SubmitJoinRequestDeps } from './join-request-transitions.command.js';

/**
 * `organization.join_request.create` from the **port** (`specs/191-membership-join-requests/`
 * `contracts/join-requests.md` §1–2, research R-10, R-15): a server-side caller
 * asks for an existing account, which must be live, unblocked and in its own
 * personal Organization. On one transaction it locks the target's
 * Organization row `for update`, counts the target's requests of the store
 * day (`429 ORGANIZATION_JOIN_REQUEST_LIMIT`), refuses a second open request
 * (`409 ORGANIZATION_JOIN_REQUEST_OPEN`, also from the partial unique index)
 * and writes the request — `pending` and routed at once when the account's
 * e-mail is already confirmed, else `awaiting_email_confirmation`.
 *
 * The **registration** origin — the account and the personal Organization as
 * children, the confirmation token — is built with WP-3's registration branch
 * (T046), which supplies its inputs.
 */
export interface CreateJoinRequestDeps extends SubmitJoinRequestDeps {
  readonly settings: () => Promise<{ readonly expiryDays: number; readonly dailyLimit: number; readonly timeZone: string }>;
}

export interface CreateJoinRequestInput {
  readonly account: Pick<CustomerAccountRecord, 'id' | 'organizationId' | 'emailVerifiedAt' | 'blockedAt' | 'deletedAt' | 'preferredLanguage'>;
  readonly organizationId: string;
  readonly note?: string | null;
  readonly salesChannelId?: string | null;
  readonly now?: Date;
}

export function makeCreateJoinRequestCommand(deps: CreateJoinRequestDeps, input: CreateJoinRequestInput): Command<JoinRequestOutcome> & {
  readonly action: string;
} {
  const requestId = randomUUID();
  const note = cleanText(input.note, JOIN_REQUEST_NOTE_MAX);
  return {
    action: 'organization.join_request.create',
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: requestId,
    hookData: (outcome) => joinRequestHookData(outcome.view, outcome.salesChannelId),
    outboxData: (outcome) => joinRequestOutbox(outcome.view),
    event: (outcome) => {
      const payload: OrganizationJoinRequestCreatedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        requestId: outcome.view.id,
        organizationId: outcome.view.organizationId,
        customerAccountId: outcome.view.customerAccountId,
      };
      return { eventName: ORGANIZATION_JOIN_REQUEST_CREATED_EVENT, payload };
    },
    run: async ({ em }) => {
      const now = input.now ?? new Date();
      // 1. The target, locked: the limit count below cannot be overshot (R-15).
      if (!isUuidShape(input.organizationId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      const target = await em.findOne(Organization, { id: input.organizationId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (target === null || target.deletedAt || target.mergedIntoOrganizationId || target.isPersonal || !target.taxId) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }

      // 2. The account: live, unblocked, in its own personal Organization.
      const { account } = input;
      if (account.deletedAt || account.blockedAt) throw joinRequestNotApprovable('account_unavailable');
      const home = await em.findOne(Organization, { id: account.organizationId });
      if (home === null || !home.isPersonal || home.personalAccountId !== account.id) throw joinRequestNotApprovable('account_moved');

      // 3. One open request per account (FR-080), and the target's daily limit (FR-081).
      const open = await em.count(OrganizationJoinRequest, {
        customerAccountId: account.id,
        state: { $in: [...ORGANIZATION_JOIN_REQUEST_OPEN_STATES] },
      });
      if (open > 0) throw joinRequestOpen();
      const settings = await deps.settings();
      const today = await em.count(OrganizationJoinRequest, {
        organizationId: target.id,
        createdAt: { $gte: dailyWindowStart(now, settings.timeZone) },
      });
      assertWithinJoinRequestLimit(today, settings.dailyLimit);

      // 4. The request; routed at once when the address is already confirmed (R-11).
      const row = em.create(OrganizationJoinRequest, {
        id: requestId,
        organizationId: target.id,
        customerAccountId: account.id,
        origin: 'port',
        requestedTaxId: target.taxId,
        note,
        salesChannelId: input.salesChannelId ?? null,
        language: account.preferredLanguage ?? 'en',
        expiresAt: new Date(now.getTime() + settings.expiryDays * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
      });
      if (account.emailVerifiedAt) {
        row.state = 'pending';
        await captureRouting(em, deps, row);
      }
      try {
        em.persist(row);
        await em.flush();
      } catch (error) {
        if (error instanceof UniqueConstraintViolationException) throw joinRequestOpen();
        throw error;
      }
      return {
        result: outcomeOf(row),
        before: null,
        after: {
          ...joinRequestAuditState(row),
          customerAccountId: account.id,
          changedFields: ['customerAccountId', 'organizationId', 'state', ...(note ? ['note'] : [])].sort(),
        },
      };
    },
  };
}
