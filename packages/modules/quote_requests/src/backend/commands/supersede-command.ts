import { randomUUID } from 'node:crypto';
import { RFQ_SUPERSEDED_EVENT, type RfqSupersededEvent } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { EventBase } from '@endora-commerce/platform/events';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import type { RfqEventService } from '../services/rfq-event-service.js';

export interface SupersedeQuoteRequestInput {
  /** The base quote A, its row already locked `for update` by the share. */
  readonly quoteRequestId: string;
  /** The derived quote B whose share closes it. */
  readonly supersededByQuoteRequestId: string;
  readonly actor: { readonly adminUserId: string | null; readonly roleLabel: string | null };
  readonly now: Date;
}

export interface SupersedeQuoteRequestResult {
  readonly quote: QuoteRequest;
}

/**
 * `quote_request.supersede` — the closure of a base quote A by the share of a quote B derived from it
 * (`specs/213-quote-base-document/` FR-051, FR-057 – FR-059; research R-06; data-model §2, §5).
 *
 * Run **only** as a child of `quote_request.share`, with `ctx.run`, after the share has taken the
 * orders lock on A, locked both rows in id order and judged A open and closable: this Command judges
 * nothing. One transaction with the share, two audit entries, and `rfq.superseded.v1` dispatched once
 * on the share's commit, or never.
 *
 * It writes the status, `superseded_at`, clears an awaiting revision, bumps `version`, and appends A's
 * `superseded` history entry naming B (FR-058). No notification: the derived quote's `prepared` is the
 * only one (Q11). Not hookable, and not reversible: it declares no revert records, and *Superseded* is
 * final (FR-057).
 */
export function makeSupersedeQuoteRequestCommand(
  input: SupersedeQuoteRequestInput,
  deps: { readonly eventService: Pick<RfqEventService, 'append'> },
): Command<SupersedeQuoteRequestResult> {
  return {
    action: 'quote_request.supersede',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    run: async ({ em }) => {
      const quote = await em.findOne(QuoteRequest, { id: input.quoteRequestId });
      if (!quote) throw new Error(`quote_request.supersede: the base quote ${input.quoteRequestId} is not readable on the share's transaction.`);
      // `specs/conventions/audit-state.md` list 1: a status code, dates, a version, an id of another record.
      const before = { status: quote.status, version: quote.version };
      quote.status = 'Superseded';
      quote.supersededAt = input.now;
      quote.awaitingCustomerRevisionAcceptance = false;
      quote.version += 1;
      await em.flush();
      await deps.eventService.append(
        {
          quoteRequestId: quote.id,
          eventType: 'superseded',
          actor: { adminUserId: input.actor.adminUserId, roleLabel: input.actor.roleLabel },
          payload: { type: 'superseded', supersededByRfqId: input.supersededByQuoteRequestId },
        },
        em,
      );
      return {
        result: { quote },
        before,
        after: {
          status: quote.status,
          supersededAt: input.now.toISOString(),
          version: quote.version,
          supersededByQuoteRequestId: input.supersededByQuoteRequestId,
        },
      };
    },
    event: ({ quote }) => {
      const payload: RfqSupersededEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        rfqId: quote.id,
        supersededByRfqId: input.supersededByQuoteRequestId,
        organizationId: quote.organizationId,
      };
      return { eventName: RFQ_SUPERSEDED_EVENT, payload: payload as EventBase };
    },
  };
}
