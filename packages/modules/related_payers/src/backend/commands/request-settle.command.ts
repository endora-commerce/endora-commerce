import { LockMode } from '@mikro-orm/core';
import {
  RELATED_PAYERS_EVENTS,
  type RelatedPayerRequestEventV1,
} from '@endora-commerce/contracts';
import type { Command, CommandContext, CommandEvent } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { RelatedPayerRequest } from '../entities/related-payer-request.entity.js';

export function requestEvent(eventName: string, request: RelatedPayerRequest, linkId?: string): CommandEvent {
  const payload: RelatedPayerRequestEventV1 = {
    requestId: request.id,
    direction: request.direction,
    senderOrganizationId: request.organizationId,
    counterpartyOrganizationId: request.counterpartyOrganizationId,
    routing: request.routing,
    state: request.state,
    salesChannelId: request.salesChannelId,
    ...(linkId ? { linkId } : {}),
  };
  return { eventName, payload: payload as never };
}

/**
 * Every pending request that asks for this buyer and this payer to be linked, whichever side sent
 * it, row-locked in one order. Whoever creates the link takes these locks **before** it writes the
 * link: of two requests of one pair accepted together the second waits here, and then finds its
 * own already decided.
 */
export async function lockPendingRequestsOfPair(
  em: CommandContext['em'],
  buyerOrganizationId: string,
  payerOrganizationId: string,
): Promise<RelatedPayerRequest[]> {
  // The other side may have sent one: its row is outside the caller's own reach.
  return withSystemScope('related_payers: pending requests of a pair being linked', () =>
    em.find(
      RelatedPayerRequest,
      {
        state: 'pending',
        $or: [
          { direction: 'buyer_request', organizationId: buyerOrganizationId, counterpartyOrganizationId: payerOrganizationId },
          { direction: 'payer_invitation', organizationId: payerOrganizationId, counterpartyOrganizationId: buyerOrganizationId },
        ],
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: 'asc' } },
    ),
  );
}

/**
 * `related_payers.request.settle` (issue #3381) — a request answered by a link its pair got another
 * way: an acceptance of another request, the operator, or an automation. A child of
 * `related_payers.link.create`, on a request that Command already holds locked. It writes no outbox
 * row: nobody decided this request, so nobody is told a second time.
 */
export function requestSettleCommand(request: RelatedPayerRequest, linkId: string): Command<RelatedPayerRequest> {
  return {
    action: 'related_payers.request.settle',
    objectType: 'related_payer_request',
    objectId: request.id,
    async run({ em }) {
      request.state = 'active';
      request.decidedAt = new Date();
      request.decidedByKind = 'system';
      request.linkId = linkId;
      request.version += 1;
      await em.flush();
      return { result: request, before: { state: 'pending' }, after: { state: 'active', linkId } };
    },
    event: (settled) => requestEvent(RELATED_PAYERS_EVENTS.REQUEST_DECIDED, settled, linkId),
  };
}
