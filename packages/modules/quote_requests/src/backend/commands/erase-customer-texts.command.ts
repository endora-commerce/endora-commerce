import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestCustomerErasure } from '../entities/quote-request-customer-erasure.entity.js';
import { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { QuoteRequestRevision } from '../entities/quote-request-revision.entity.js';
import { customerTextsOf, noteText } from '../services/customer-text-authorship.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const QUOTE_REQUEST_ERASE_CUSTOMER_TEXTS_ACTION = 'quote_request.erase_customer_texts';

/**
 * The version of the rules below (issue #3914). Raise it by one when a new place starts to hold a
 * text a customer writes, or a rule changes: the daily pass then takes every account done under an
 * older version up again.
 */
export const CUSTOMER_TEXT_ERASURE_RULES_VERSION = 1;

/** The advisory-lock namespace of an account's erasure (the first key of the two-key form). */
const ERASURE_LOCK_NAMESPACE = 3914;

/** The history-entry fields that hold a text the entry's actor wrote: a decline's reason, a comment. */
const EVENT_TEXT_KEYS = ['reason', 'note'] as const;

/** What one run removed: counts, never a text. */
export interface CustomerTextErasureCounts {
  readonly quoteRequestCount: number;
  readonly revisionCount: number;
  readonly historyEntryCount: number;
}

export interface EraseCustomerTextsInput {
  readonly customerAccountId: string;
  /** Whole families of requests (a request and those made from it): a copy of a text is judged by where it came from. */
  readonly quoteRequestIds: readonly string[];
  /** The account's last page: records the account as done under the current rules. */
  readonly complete: boolean;
  readonly now: Date;
  /** The module's erasure grant for this action; without it the composed bus refuses the run. */
  readonly erasure?: ErasureGrant | undefined;
}

/**
 * `quote_request.erase_customer_texts` — the texts an anonymised customer wrote on quote requests
 * (issue #3914): the note of a request, the notes of its lines, their copies in the revisions and
 * on the requests made from it, and the reason of a decline on the request and in its history. A
 * text is the customer's when `customer-text-authorship.ts` says so; a colleague's and an
 * operator's stay, unless it contains the whole of the customer's. On the requests whose contact the customer is, the *PDF sent* entries also lose
 * the addresses the PDF went to: one an operator typed cannot be told from the customer's.
 *
 * Each text becomes `null`, which every reader reads as "none given". The requests, lines, prices,
 * statuses and dates stay — `updated_at` included, so nothing moves in a list. `version` moves on
 * a request that changed: an open edit form, which still holds the note, is refused rather than
 * saving it back.
 *
 * Idempotent: a run that finds nothing records no entry. The requests are taken `for update` in id
 * order, and two runs for one account wait for each other.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13): the manifest lists it in
 * `erasureActions`, and the bus runs it only with the grant from `ctx.erasureGrant`.
 */
export function makeEraseCustomerTextsCommand(input: EraseCustomerTextsInput): Command<CustomerTextErasureCounts> {
  const { customerAccountId } = input;
  return {
    action: QUOTE_REQUEST_ERASE_CUSTOMER_TEXTS_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      await em.execute('select pg_advisory_xact_lock(?::int, hashtext(?))', [ERASURE_LOCK_NAMESPACE, customerAccountId]);
      const counts = await eraseTexts(em, customerAccountId, input.quoteRequestIds);
      if (input.complete) await markDone(em, customerAccountId, input.now);
      const changed = counts.quoteRequestCount + counts.revisionCount + counts.historyEntryCount > 0;
      return changed ? { result: counts, before: null, after: { ...counts } } : { result: counts, skipAudit: true };
    },
  };
}

async function eraseTexts(
  em: EntityManager,
  customerAccountId: string,
  quoteRequestIds: readonly string[],
): Promise<CustomerTextErasureCounts> {
  if (quoteRequestIds.length === 0) return { quoteRequestCount: 0, revisionCount: 0, historyEntryCount: 0 };
  const quotes = await em.find(
    QuoteRequest,
    { id: { $in: [...quoteRequestIds] } },
    { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE, disableIdentityMap: true },
  );
  const inFamily = { quoteRequestId: { $in: quotes.map((quote) => quote.id) } };
  const read = { disableIdentityMap: true } as const;
  const items = await em.find(QuoteRequestItem, inFamily, { ...read, fields: ['id', 'quoteRequestId', 'productId', 'variantId', 'lineNote'] });
  const revisions = await em.find(QuoteRequestRevision, inFamily, {
    ...read,
    fields: ['id', 'quoteRequestId', 'revisionNumber', 'createdByCustomerAccountId', 'headerNoteSnapshot', 'itemsSnapshot'],
  });
  const events = await em.find(QuoteRequestEvent, inFamily, {
    ...read,
    fields: ['id', 'quoteRequestId', 'eventType', 'actorCustomerAccountId', 'payload'],
  });

  const theirs = customerTextsOf(
    quotes.map((quote) => ({
      id: quote.id,
      sourceId: quote.baseQuoteRequestId ?? null,
      customerAccountId: quote.customerAccountId,
      createdByAdminUserId: quote.createdByAdminUserId ?? null,
      headerNote: quote.headerNote ?? null,
      lines: items.filter((item) => item.quoteRequestId === quote.id),
      revisions: revisions.filter((revision) => revision.quoteRequestId === quote.id),
    })),
    customerAccountId,
  );
  const isTheirs = (quoteRequestId: string, note: string | null | undefined): boolean =>
    theirs.get(quoteRequestId)?.has(noteText(note)) === true;

  let quoteRequestCount = 0;
  let revisionCount = 0;
  let historyEntryCount = 0;
  // `nativeUpdate` throughout: a managed write would stamp `updated_at`.
  for (const quote of quotes) {
    const itemIds = items.filter((item) => item.quoteRequestId === quote.id && isTheirs(quote.id, item.lineNote)).map((item) => item.id);
    const headerNote = isTheirs(quote.id, quote.headerNote);
    // The reason is one field, written by whoever cancelled: the customer who declined, or an operator.
    const reason =
      quote.cancellationReason != null &&
      events.some(
        (event) =>
          event.quoteRequestId === quote.id && event.eventType === 'canceled' && event.actorCustomerAccountId === customerAccountId,
      );
    if (itemIds.length === 0 && !headerNote && !reason) continue;
    if (itemIds.length > 0) await em.nativeUpdate(QuoteRequestItem, { id: { $in: itemIds } }, { lineNote: null });
    await em.nativeUpdate(
      QuoteRequest,
      { id: quote.id },
      {
        headerNote: headerNote ? null : (quote.headerNote ?? null),
        cancellationReason: reason ? null : (quote.cancellationReason ?? null),
        version: quote.version + 1,
      },
    );
    quoteRequestCount += 1;
  }
  for (const revision of revisions) {
    const headerNote = isTheirs(revision.quoteRequestId, revision.headerNoteSnapshot);
    const lines = revision.itemsSnapshot.some((line) => isTheirs(revision.quoteRequestId, line.lineNote));
    if (!headerNote && !lines) continue;
    await em.nativeUpdate(
      QuoteRequestRevision,
      { id: revision.id },
      {
        ...(headerNote ? { headerNoteSnapshot: null } : {}),
        ...(lines
          ? {
              itemsSnapshot: revision.itemsSnapshot.map((line) =>
                isTheirs(revision.quoteRequestId, line.lineNote) ? { ...line, lineNote: null } : line,
              ),
            }
          : {}),
      },
    );
    revisionCount += 1;
  }
  const asContact = new Set(quotes.filter((quote) => quote.customerAccountId === customerAccountId).map((quote) => quote.id));
  for (const event of events) {
    const payload = erasedPayload(event, customerAccountId, asContact.has(event.quoteRequestId));
    if (payload === null) continue;
    await em.nativeUpdate(QuoteRequestEvent, { id: event.id }, { payload });
    historyEntryCount += 1;
  }
  return { quoteRequestCount, revisionCount, historyEntryCount };
}

/** The entry's payload without what goes, or `null` when it holds none of it. */
export function erasedPayload(
  event: Pick<QuoteRequestEvent, 'eventType' | 'actorCustomerAccountId' | 'payload'>,
  customerAccountId: string,
  isContact: boolean,
): Record<string, unknown> | null {
  const erased: Record<string, unknown> = {};
  if (event.actorCustomerAccountId === customerAccountId) {
    for (const key of EVENT_TEXT_KEYS) if (typeof event.payload[key] === 'string') erased[key] = null;
  }
  const recipients = event.payload['recipients'];
  if (isContact && event.eventType === 'pdf-sent' && Array.isArray(recipients) && recipients.length > 0) erased['recipients'] = [];
  return Object.keys(erased).length === 0 ? null : { ...event.payload, ...erased };
}

async function markDone(em: EntityManager, customerAccountId: string, now: Date): Promise<void> {
  const done = await em.findOne(QuoteRequestCustomerErasure, { customerAccountId });
  if (done === null) {
    em.persist(
      em.create(QuoteRequestCustomerErasure, { customerAccountId, rulesVersion: CUSTOMER_TEXT_ERASURE_RULES_VERSION, erasedAt: now }),
    );
  } else {
    done.rulesVersion = CUSTOMER_TEXT_ERASURE_RULES_VERSION;
    done.erasedAt = now;
  }
  await em.flush();
}
