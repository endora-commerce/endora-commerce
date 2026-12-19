import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  returnCaseOrderLockKey,
  type AggregateCommandOptions,
  type CorrectiveInvoicePort,
  type PendingCorrectiveInvoices,
  type ReturnCaseCommandPort,
  type ReturnCaseCorrectiveInvoice,
} from '@endora-commerce/contracts';
import { assertCallerSource, withCallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { returnedLineDiscount } from '../domain/refund-math.js';
import {
  makeRecordCorrectiveInvoiceCommand,
  type CorrectiveInvoiceTrigger,
  type RecordCorrectiveInvoiceInput,
} from '../commands/return-case-corrective-invoice-record.command.js';
import { buildCorrectionInput } from './correction-input.js';

/**
 * The outcomes a complaint's correction still to be issued is waiting in.
 *
 * `not_due` is the legacy one: 0.115.0 recorded a complaint settled with money
 * before the order's first VAT invoice as `not_due`, the outcome the corrective
 * path's `order_not_invoiced` answer gave every case then, and nothing
 * backfills it. A complaint's `not_due` is read as `awaiting_invoice`: the
 * refund keeps no reason of its own, but since 0.116.0 no complaint is ever
 * recorded `not_due` again, and in 0.115.0 `not_due` was written only for
 * `order_not_invoiced`. So the case's `kind = complaint` is what tells it from a
 * return, whose `not_due` is final (#435) and is never read here.
 */
const PENDING: ReadonlyArray<Refund['correctiveInvoiceOutcome']> = ['awaiting_invoice', 'failed', 'not_due'];

/** How long the operator's action waits for a settlement or an issuance of the same order. */
const LOCK_TIMEOUT = '15s';
/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

export interface ReturnCorrectiveInvoiceServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** `invoices`' corrective path, resolved per call (`refuses-without` in the manifest). */
  correctiveInvoice: CorrectiveInvoicePort;
  /** `returns.time_zone` for a sales channel: the agreed day is a calendar day in it. */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
}

type Attempt =
  | { outcome: 'issued'; invoiceId: string; number: string }
  | { outcome: 'failed'; code: string; error: unknown }
  | { outcome: 'waiting'; current: Refund['correctiveInvoiceOutcome'] };

/**
 * The corrections a complaint settled with money waits for (issue #2754).
 *
 * A complaint refunded as a price reduction before the order's first VAT
 * invoice is a reduction granted after delivery: that invoice is issued at full
 * value, and its correction follows it straight away — through the same
 * corrective path as a complaint settled after the invoice, with the input
 * {@link buildCorrectionInput} builds for both. The settlement leaves such a
 * refund `awaiting_invoice`; issuing the invoice asks this service, through
 * `returnCaseCommandPort`, to issue what waits. A correction that cannot be made
 * leaves the invoice standing and the refund `failed`, and an operator issues it
 * from the case. A complaint 0.115.0 left on `not_due` for the same reason is
 * picked up the same way (see {@link PENDING}). Every move of the outcome is one Command,
 * `return_case.corrective_invoice.record`; the correction is keyed by its case,
 * so a retry never issues a second document.
 */
export class ReturnCorrectiveInvoiceService implements ReturnCaseCommandPort {
  constructor(private readonly deps: ReturnCorrectiveInvoiceServiceDeps) {}

  /**
   * After the order's first VAT invoice: every pending correction of the
   * order's complaints, oldest refund first. Takes no lock — the caller holds
   * the order's returns lock for the whole issuance.
   */
  async issuePendingCorrectiveInvoices(
    orderId: string,
    options: AggregateCommandOptions = {},
  ): Promise<PendingCorrectiveInvoices> {
    assertCallerSource(options);
    const em = this.deps.emFactory();
    const out: PendingCorrectiveInvoices = { issued: [], failed: [] };
    // The organisation-scoped load of the order's cases is the scope: refunds
    // are read only for those cases.
    const cases = await em.find(ReturnCase, { orderId, kind: 'complaint' });
    if (cases.length === 0) return out;
    const refunds = await em.find(
      Refund,
      { returnCaseId: { $in: cases.map((c) => c.id) }, correctiveInvoiceOutcome: { $in: [...PENDING] } },
      { orderBy: { createdAt: 'asc', id: 'asc' } },
    );
    for (const refund of refunds) {
      const rc = cases.find((c) => c.id === refund.returnCaseId)!;
      let attempt: Attempt;
      try {
        attempt = await this.#attempt(em, rc, refund, 'invoice_issued', options);
      } catch (error) {
        // A switched-off `invoices` is a presence answer: the caller reports it.
        rethrowIfModuleDisabled(error);
        // Anything else — the lines unreadable, the outcome not recorded — is
        // this case's failure, never the invoice's: it is committed with the
        // caller's unit of work and stands (review of #2756). Reported here,
        // and the case goes on waiting for an operator.
        attempt = { outcome: 'failed', code: codeOf(error), error };
      }
      if (attempt.outcome === 'issued') {
        out.issued.push({ returnCaseId: rc.id, invoiceId: attempt.invoiceId, number: attempt.number });
      } else if (attempt.outcome === 'failed') {
        out.failed.push({ returnCaseId: rc.id, code: attempt.code });
      }
    }
    return out;
  }

  /**
   * The operator's *Issue corrective invoice* on a complaint whose correction
   * waits, failed, or was left `not_due` by 0.115.0: under the order's returns lock, as a settlement and an issuance
   * hold it. An issued one answers as it is. A refusal is recorded `failed` and
   * then answered, so the operator reads why.
   */
  async issueForCase(caseId: string): Promise<ReturnCaseCorrectiveInvoice> {
    if (!isUuidShape(caseId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { id: caseId });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    if (rc.orderId == null) throw notPending();
    const connection = em.getConnection();
    return connection.transactional(async (lock) => {
      await connection.execute(`select set_config('lock_timeout', ?, true)`, [LOCK_TIMEOUT], 'all', lock);
      try {
        await connection.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(rc.orderId!)], 'all', lock);
      } catch (err) {
        if ((err as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw err;
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_SETTLEMENT_IN_PROGRESS,
          'Another return of this order is being settled. Try again in a moment.',
          { orderId: rc.orderId },
        );
      }
      // Read again under the lock: an issuance that held it may have issued it.
      const fresh = this.deps.emFactory();
      const refund = await fresh.findOne(Refund, { returnCaseId: rc.id }, { orderBy: { createdAt: 'desc', id: 'desc' } });
      if (!refund) throw notPending();
      if (refund.correctiveInvoiceOutcome === 'issued') {
        return { outcome: 'issued', invoiceId: refund.correctiveInvoiceId ?? null };
      }
      if (rc.kind !== 'complaint' || !PENDING.includes(refund.correctiveInvoiceOutcome)) throw notPending();
      const attempt = await this.#attempt(fresh, rc, refund, 'operator', {});
      if (attempt.outcome === 'failed') throw attempt.error;
      // Still no VAT invoice: the outcome stays what it was, and so does the answer.
      return attempt.outcome === 'issued'
        ? { outcome: 'issued', invoiceId: attempt.invoiceId }
        : { outcome: attempt.current, invoiceId: null };
    });
  }

  /** One correction: built as the settlement builds it, issued, and its outcome recorded. */
  async #attempt(
    em: EntityManager,
    rc: ReturnCase,
    refund: Refund,
    trigger: CorrectiveInvoiceTrigger,
    options: AggregateCommandOptions,
  ): Promise<Attempt> {
    const items = await em.find(ReturnCaseItem, { returnCaseId: rc.id }, { orderBy: { id: 'asc' } });
    const input = buildCorrectionInput({
      rc: { id: rc.id, kind: rc.kind, orderId: rc.orderId!, currency: rc.currency, rmaNumber: rc.rmaNumber ?? null },
      lines: items.map((it) => ({
        orderItemId: it.orderItemId!,
        productName: it.productName,
        quantity: it.quantity,
        amount: Number(it.approvedRefundAmount),
        discount: returnedLineDiscount(it.defaultDiscountAmount),
      })),
      total: Number(refund.amount),
      deliveryRefund: rc.approvedDeliveryRefund,
      surchargeRefund: rc.approvedSurchargeRefund,
      // The day the reduction was agreed: the settlement resolves the case at it.
      agreedAt: rc.resolvedAt ?? refund.createdAt,
      timeZone: await this.deps.resolveTimeZone(rc.salesChannelId),
    });
    let result: Awaited<ReturnType<CorrectiveInvoicePort['createCorrection']>>;
    try {
      result = await this.deps.correctiveInvoice.createCorrection(input);
    } catch (error) {
      // A switched-off `invoices` is a presence answer, never a failed correction.
      rethrowIfModuleDisabled(error);
      // Narrow on purpose: the invoice this correction follows is already issued
      // and stands (issue #2754). The refusal is recorded on the refund, where an
      // operator issues the correction again, and named to the caller.
      await this.#record(rc, refund, { outcome: 'failed' }, trigger, options);
      return { outcome: 'failed', code: codeOf(error), error };
    }
    // Still no VAT invoice to correct: nothing changes, it goes on waiting.
    if (!result.issued) return { outcome: 'waiting', current: refund.correctiveInvoiceOutcome };
    await this.#record(rc, refund, { outcome: 'issued', invoiceId: result.invoiceId }, trigger, options);
    return { outcome: 'issued', invoiceId: result.invoiceId, number: result.number };
  }

  /** `return_case.corrective_invoice.record`, under the caller's source. */
  async #record(
    rc: ReturnCase,
    refund: Refund,
    next: RecordCorrectiveInvoiceInput['next'],
    trigger: CorrectiveInvoiceTrigger,
    options: AggregateCommandOptions,
  ): Promise<void> {
    await this.deps.commandBus.run<void>(
      withCallerOptions<void>(
        makeRecordCorrectiveInvoiceCommand({ returnCaseId: rc.id, refundId: refund.id, next, trigger }),
        options,
      ),
    );
  }
}

/** The code a failed correction is reported with: the refusal's own, else `INTERNAL`. */
function codeOf(error: unknown): string {
  return error instanceof HttpError ? error.code : ERROR_CODES.INTERNAL;
}

function notPending(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.INVALID_TRANSITION,
    'This case has no corrective invoice waiting to be issued.',
    { code: 'corrective_invoice_not_pending' },
  );
}
