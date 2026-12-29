import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import {
  ERROR_CODES,
  OPEN_QUOTE_REQUEST_STATUSES,
  QUOTE_REQUEST_HOOKABLE_ACTIONS,
  RFQ_SHARED_EVENT,
  type OrderQuoteSourcePort,
  type QuoteRequestShareHookData,
  type RfqSharedEvent,
  type RfqStatus,
  type SalesRepAssignmentPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { EventBase } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { adminCanSeeOrganization, isPlatformWideScope } from '../services/admin-org-visibility.js';
import type { QuoteVisibility } from '../services/quote-visibility.js';
import { loadArrangedQuoteLines } from '../services/line-order.js';
import {
  applyShare,
  customerUnavailableError,
  unpricedLinesRefusal,
  type ApplyShareDeps,
} from '../services/operator-quote-sharing.js';
import { missingVariantRefusal, type QuoteLineVariantReads } from '../services/quote-line-variants.js';
import type { PartyCandidatesService } from '../services/party-candidates-service.js';
import { payerFreezeRefusal } from '../services/party-rules.js';
import { assertNotSuperseded } from '../services/superseded-guard.js';
import { makeSupersedeQuoteRequestCommand } from './supersede-command.js';

/**
 * `quote_request.share` — an operator shares an unshared quote with its
 * customer (`specs/192-quote-request-draft-share/`, research R-4;
 * `contracts/admin-api.md` §1; `contracts/share-hook.md`).
 *
 * A Command on the bus, so the share is audited by the bus (Principle XIII)
 * and is the point other modules refuse a share at: the action is declared
 * hookable (`beforeCommit`), and every present hook runs after `run`, inside
 * this transaction, on the row already written shared. A hook's refusal rolls
 * back the row, the `shared` entry and the `prepared` records together, so
 * the quote stays unshared and nobody is told (FR-028).
 *
 * Not reversible: a share sends e-mail, which no undo can recall.
 *
 * The checks run in the contract's order and each refusal writes nothing:
 * visibility → already shared → status → version → unpriced lines → lines without a variant → payer →
 * customer. `specs/199-quote-request-parties/` T024: the payer must be picked
 * and still one of the branch's candidates, and the share fixes it (research
 * R-03); the customer may be a head-office account holding roll-up (R-05). The row is read `for update`, so concurrent shares serialise and
 * the second reads it shared (FR-024, R-6).
 *
 * `specs/209-quote-led-crm/` T016 — the share announces `rfq.shared.v1` once it committed;
 * a refusal or a hook's veto rolls back and announces nothing. Not offered to webhooks.
 */

export interface ShareCommandDeps extends ApplyShareDeps {
  readonly salesRepScope: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  /** The module's visibility setting (`specs/222-quote-request-visibility/`), beside the reach. */
  readonly quoteVisibility: Pick<QuoteVisibility, 'sees'>;
  /** Issue #3558 — the products and variants the quote's lines name. */
  readonly catalogProducts: QuoteLineVariantReads;
  /** `specs/199-quote-request-parties/` — the branch's root and payer candidates now. */
  readonly partyCandidates: Pick<PartyCandidatesService, 'resolve' | 'contactFacts'>;
  /** Whether the ambient scope reaches every organisation. Injectable for the unit test only. */
  readonly isPlatformAdmin?: () => boolean;
  /** The share's moment. Injectable for the unit test only. */
  readonly now?: () => Date;
  /**
   * `specs/219-quote-base-document/` (FR-056, research R-06) — `orders`' lock on the base quote,
   * taken on this transaction before any quote row is locked. Asked only when a share would close
   * a base quote; `orders` is non-deactivatable, so it is always composed.
   */
  readonly orderQuoteSource?: Pick<OrderQuoteSourcePort, 'lockForSupersession'>;
  /** Where a share that keeps the link only, because the base is out of reach, is said. */
  readonly log?: { warn(context: Record<string, unknown>, message: string): void };
}

export interface ShareQuoteRequestInput {
  readonly quoteRequestId: string;
  /** `If-Match`, when the caller sent one. */
  readonly expectedVersion: number | null;
  /** Recorded on the `shared` entry as the actor's role, as every admin entry is. */
  readonly roleLabel: string | null;
  /**
   * `specs/219-quote-base-document/` (FR-055, research R-11) — the base quote's status as the share
   * confirmation showed it. An `Approved` base is closed only when this says `Approved`.
   */
  readonly confirmedBaseQuoteStatus?: RfqStatus;
}

export interface ShareQuoteRequestResult {
  readonly quote: QuoteRequest;
}

const notFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');

const OPEN = new Set<string>(OPEN_QUOTE_REQUEST_STATUSES);

interface LockedRow {
  readonly id: string;
  readonly organization_id: string;
  readonly status: string;
  readonly base_quote_request_id: string | null;
  readonly base_quote_on_share: 'close' | 'keep_open' | null;
  /** What `quote_requests.visibility` reads of a base (`specs/222-quote-request-visibility/`). */
  readonly created_by_admin_user_id: string | null;
  readonly assigned_admin_user_id: string | null;
}

export function makeShareQuoteRequestCommand(
  input: ShareQuoteRequestInput,
  deps: ShareCommandDeps,
): Command<ShareQuoteRequestResult> {
  return {
    action: QUOTE_REQUEST_HOOKABLE_ACTIONS.share.action,
    objectType: QUOTE_REQUEST_HOOKABLE_ACTIONS.share.objectType,
    objectId: input.quoteRequestId,
    run: async ({ em, actor, run }) => {
      if (!isUuidShape(input.quoteRequestId)) throw notFound();
      // `specs/219-quote-base-document/` research R-06 — the lock order every share takes:
      //  1. B read plainly for its base and its choice (the base id never changes; the choice is
      //     read again under the row lock), and the caller's reach on B judged on that read;
      //  2. with a base and the choice *close*: `orders`' lock on A, on this transaction, and
      //     whether an Order names A;
      //  3. both quote rows `for update`, in id order, in one statement;
      //  4. the share's own checks on B, in today's order;
      //  5. whether this share may close A at all; 6. A's status, then B, then A.
      // The rows are read past the tenant filter: A may be out of this administrator's reach, which
      // step 5 judges and nothing tells.
      const [plain] = await em.execute<LockedRow[]>(
        `select "id", "organization_id", "status", "base_quote_request_id", "base_quote_on_share", "created_by_admin_user_id", "assigned_admin_user_id" from "quote_requests" where "id" = ?`,
        [input.quoteRequestId],
      );
      if (!plain) throw notFound();
      // Reach and `quote_requests.visibility` are judged on the plain read first, so a caller who may
      // not see B is answered the `404` of an unknown id before any lock is taken, the orders lock
      // included; both are judged again on the locked row below.
      const canSee = (organizationId: string) =>
        adminCanSeeOrganization(deps.salesRepScope, actor.actorAdminUserId, organizationId, deps.isPlatformAdmin ?? isPlatformWideScope);
      if (
        !(await canSee(plain.organization_id)) ||
        !(await deps.quoteVisibility.sees({
          organizationId: plain.organization_id,
          createdByAdminUserId: plain.created_by_admin_user_id,
          assignedAdminUserId: plain.assigned_admin_user_id,
        }))
      ) {
        throw notFound();
      }
      const baseId = plain.base_quote_request_id;
      const closingAtStart = baseId !== null && plain.base_quote_on_share === 'close';
      let orderExists = false;
      if (closingAtStart) {
        if (!deps.orderQuoteSource) throw new Error('quote_request.share: orderQuoteSourcePort is not composed.');
        ({ orderExists } = await deps.orderQuoteSource.lockForSupersession({ quoteRequestId: baseId, tx: em }));
      }
      const locked = new Map(
        (
          await em.execute<LockedRow[]>(
            `select "id", "organization_id", "status", "base_quote_request_id", "base_quote_on_share", "created_by_admin_user_id", "assigned_admin_user_id" from "quote_requests"
              where "id" in (${baseId === null ? '?' : '?, ?'}) order by "id" for update`,
            baseId === null ? [input.quoteRequestId] : [input.quoteRequestId, baseId],
          )
        ).map((row) => [row.id, row]),
      );
      const quote = await em.findOne(QuoteRequest, { id: input.quoteRequestId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!quote) throw notFound();
      // A quote of an organisation the caller may not see answers as an unknown one.
      if (!(await canSee(quote.organizationId)) || !(await deps.quoteVisibility.sees(quote))) throw notFound();
      // `specs/219-quote-base-document/` (FR-054) — on the row as locked, after visibility and
      // before every other check.
      assertNotSuperseded(quote);
      if (quote.sharedWithCustomer) {
        throw new HttpError(409, ERROR_CODES.RFQ_ALREADY_SHARED, 'Quote Request is already shared with its customer.');
      }
      if (quote.status !== 'Created from admin') {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request cannot be shared in its current state.');
      }
      if (input.expectedVersion !== null && quote.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }
      const arranged = await loadArrangedQuoteLines(em, quote.id);
      const unpriced = unpricedLinesRefusal(arranged);
      if (unpriced) throw unpriced;
      const variantMissing = await missingVariantRefusal(deps.catalogProducts, arranged);
      if (variantMissing) throw variantMissing;
      const parties = await deps.partyCandidates.resolve(quote.organizationId, quote.salesChannelId ?? null);
      const payerRefusal = payerFreezeRefusal(
        quote.payerOrganizationId ?? null,
        parties?.candidates.map((candidate) => candidate.organizationId) ?? [],
      );
      if (payerRefusal) throw payerRefusal;
      // Read under the system scope (fix round, blocker 1): a representative of the branch only
      // must still find a head-office contact.
      const { eligibility } = await deps.partyCandidates.contactFacts(quote.customerAccountId, quote.organizationId);
      if (eligibility !== 'eligible') throw customerUnavailableError(eligibility);

      // `specs/219-quote-base-document/` (FR-051, FR-053, FR-055, FR-056; research R-06 steps 3, 5, 6).
      const base = baseId === null ? undefined : locked.get(baseId);
      const closing = base !== undefined && quote.baseQuoteOnShare === 'close';
      // The choice became *close* after step 1 read *keep open*: the orders lock was not taken, and
      // taking it now would invert the order. The caller reads again and repeats.
      if (closing && !closingAtStart) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }
      // Step 5, before A's status is looked at, so no refusal can depend on it: A and B of one
      // Organization, read from the locked rows, and A in this administrator's reach — and seen by
      // them under `quote_requests.visibility` (`specs/222-quote-request-visibility/`): a hidden A is
      // one out of reach, linked only, never closed, its status never told.
      // The same test decides what the share may record about A (*keep open* included), so B's
      // stored outcome and its audit entry say nothing of an A this share could not act on.
      const mayActOnBase =
        base !== undefined &&
        base.organization_id === quote.organizationId &&
        (await canSee(base.organization_id)) &&
        (await deps.quoteVisibility.sees({
          organizationId: base.organization_id,
          createdByAdminUserId: base.created_by_admin_user_id,
          assignedAdminUserId: base.assigned_admin_user_id,
        }));
      const mayClose = closing && mayActOnBase;
      if (closing && !mayClose) {
        deps.log?.warn(
          { quoteRequestId: quote.id, baseQuoteRequestId: base.id, organizationId: quote.organizationId },
          'quote_requests: a derived quote was shared with its link only; its base quote is out of reach, hidden, or of another Organization',
        );
      }
      // Step 6. An Order that names A wins (FR-056): A counts as completed, whatever its status says.
      const supersede = mayClose && !orderExists && OPEN.has(base.status);
      if (supersede && base.status === 'Approved' && input.confirmedBaseQuoteStatus !== 'Approved') {
        throw new HttpError(
          409,
          ERROR_CODES.RFQ_BASE_QUOTE_ACCEPTED,
          'The customer accepted the base quote in the meantime. Confirm again to close it, or keep it open.',
          { status: base.status },
        );
      }

      const now = (deps.now ?? (() => new Date()))();
      quote.payerFixedAt = now;
      // Fix round 3 (owner walk) — from the share on, the stored choice says what the share did:
      // `close` only when it closed A, `keep_open` when it left open an A it could have closed (open,
      // of B's Organization, in this administrator's reach), and nothing otherwise.
      const choiceBefore = quote.baseQuoteOnShare ?? null;
      const outcome =
        base === undefined
          ? choiceBefore
          : supersede
            ? 'close'
            : choiceBefore === 'keep_open' && mayActOnBase && OPEN.has(base.status)
              ? 'keep_open'
              : null;
      quote.baseQuoteOnShare = outcome;
      const before = {
        sharedWithCustomer: false,
        expiresAt: quote.expiresAt?.toISOString() ?? null,
        version: quote.version,
        ...(base === undefined ? {} : { baseQuoteOnShare: choiceBefore }),
      };
      await applyShare(
        em,
        quote,
        { adminUserId: actor.actorAdminUserId, roleLabel: input.roleLabel },
        now,
        deps,
      );
      await em.flush();
      if (supersede) {
        if (!run) throw new Error('quote_request.share: closing the base quote needs the Command Bus (ctx.run).');
        await run(
          makeSupersedeQuoteRequestCommand(
            {
              quoteRequestId: base.id,
              supersededByQuoteRequestId: quote.id,
              actor: { adminUserId: actor.actorAdminUserId, roleLabel: input.roleLabel },
              now,
            },
            deps,
          ),
        );
      }
      return {
        result: { quote },
        // `specs/conventions/audit-state.md` list 1: a boolean, a date, a count.
        before,
        after: {
          sharedWithCustomer: true,
          expiresAt: quote.expiresAt?.toISOString() ?? null,
          version: quote.version,
          ...(base === undefined ? {} : { baseQuoteOnShare: quote.baseQuoteOnShare ?? null }),
        },
      };
    },
    event: ({ quote }) => {
      const payload: RfqSharedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        rfqId: quote.id,
        organizationId: quote.organizationId,
        sharedByAdminUserId: quote.sharedByAdminUserId ?? null,
        sharedAt: (quote.sharedAt ?? new Date()).toISOString(),
        expiresAt: quote.expiresAt?.toISOString() ?? null,
        currentRevisionNumber: quote.currentRevisionNumber,
      };
      return { eventName: RFQ_SHARED_EVENT, payload: payload as EventBase };
    },
    hookData: ({ quote }): QuoteRequestShareHookData => ({
      quoteRequestId: quote.id,
      organizationId: quote.organizationId,
      customerAccountId: quote.customerAccountId,
      salesChannelId: quote.salesChannelId ?? null,
      currentRevisionNumber: quote.currentRevisionNumber,
      expiresAt: quote.expiresAt?.toISOString() ?? null,
    }),
  };
}
