import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  returnCaseOrderLockKey,
  type AggregateCommandOptions,
  type CorrectiveInvoiceInput,
  type CorrectiveInvoicePort,
  type CorrectionReplacement,
  type OrderReturnContextPort,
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
import { approvedAmount, returnedLineDiscount } from '../domain/refund-math.js';
import { correctionWaiverRefused } from '../domain/settlement-decision.js';
import { storedDeduction, withheldOnReturnLines } from '../domain/deduction-split.js';
import { planPreInvoiceCorrections, type PlanAbsorbed, type PlanCase } from '../domain/pre-invoice-corrections.js';
import {
  makeRecordCorrectiveInvoiceCommand,
  type CorrectiveInvoiceTrigger,
  type RecordCorrectiveInvoiceInput,
} from '../commands/return-case-corrective-invoice-record.command.js';
import { buildCorrectionInput, isoDay } from './correction-input.js';
import { refundOrderOf } from './default-refund-service.js';

type Outcome = Refund['correctiveInvoiceOutcome'];

/**
 * The outcomes a correction still to be issued waits in, of either kind:
 * before the first VAT invoice (`awaiting_invoice`) or after a refusal
 * (`failed`).
 */
const WAITING: ReadonlyArray<Outcome> = ['awaiting_invoice', 'failed'];

/**
 * Issue #2787 (Q-6) — outcomes recorded before 0.117.0 for a refund settled
 * before the order's first VAT invoice: a return's `not_due` (0.116.0 issued
 * that invoice net of it) and an opt-out (`not_requested`) of either kind.
 * Nothing waives the correction of goods returned after delivery, so the
 * issuance of the first invoice corrects them too. Once the order has an
 * invoice they are final: one issued before 0.117.0 left the goods off it.
 *
 * A complaint's `not_due` is the 0.115.0 outcome for the same refund (issue
 * #2754), the only one it ever wrote for a complaint, and always waits.
 */
const LEGACY_BEFORE_INVOICE: ReadonlyArray<Outcome> = ['not_due', 'not_requested'];

/** How long the operator's action waits for a settlement or an issuance of the same order. */
const LOCK_TIMEOUT = '15s';
/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

/** The order's first VAT invoice: its id, and when it was issued. */
export interface FirstInvoice {
  id: string;
  issuedAt: Date;
}

export interface ReturnCorrectiveInvoiceServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** `invoices`' corrective path, resolved per call (`refuses-without` in the manifest). */
  correctiveInvoice: CorrectiveInvoicePort;
  /** `returns.time_zone` for a sales channel: the days a correction names are calendar days in it. */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
  /**
   * `orders`' return context (a hard manifest dependency): the order lines'
   * ordered quantities, which tell a line returned in full, and the facts the
   * line ceiling is replayed from (issue #2787).
   */
  orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  /**
   * The order's first VAT invoice, through `invoices`' published reader
   * (issue #2787): a refund recorded before it is corrected straight after it.
   * `null` while there is none.
   */
  firstInvoice: (orderId: string) => Promise<FirstInvoice | null>;
}

/** Who asks: the issuance of the first VAT invoice, or the operator on one case. */
type Mode = 'invoice_issued' | 'operator';

/** What became of one document asked for. */
type DocumentResult =
  | { outcome: 'issued'; invoiceId: string; number: string }
  | { outcome: 'failed'; code: string; error: unknown }
  | { outcome: 'waiting' };

/** One correction to ask for: its owner, the refunds it also accounts for, its input. */
interface Job {
  owner: { rc: ReturnCase; refund: Refund; pending: boolean };
  input: CorrectiveInvoiceInput;
}

/** The order's money cases, each with its latest refund. */
interface OrderRefunds {
  cases: Map<string, ReturnCase>;
  refunds: Map<string, Refund>;
}

/**
 * The corrections a settled case with money waits for (issues #2754, #2787).
 *
 * The order's first VAT invoice documents the sale at full value, and each
 * case settled with money before it — a complaint's price reduction, a return
 * of goods — is documented by a corrective invoice issued straight after it,
 * through the same corrective path as a case settled after the invoice. The
 * settlement leaves such a refund `awaiting_invoice`; issuing the invoice asks
 * this service, through `returnCaseCommandPort`, to issue what waits, in the
 * plan {@link planPreInvoiceCorrections} makes: one document per case, and a
 * line returned in full carrying the complaint money on it (Q-B). A correction
 * that cannot be made leaves the invoice standing and the refund `failed`, and
 * an operator issues it from the case. Every move of an outcome is one
 * Command, `return_case.corrective_invoice.record`; a correction is keyed by
 * its case, so a retry never issues a second document.
 */
export class ReturnCorrectiveInvoiceService implements ReturnCaseCommandPort {
  constructor(private readonly deps: ReturnCorrectiveInvoiceServiceDeps) {}

  /**
   * After the order's first VAT invoice: every pending correction of the
   * order's cases, in the order their refunds were recorded. Takes no lock —
   * the caller holds the order's returns lock for the whole issuance.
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
    const order = await loadOrderRefunds(em, orderId);
    if (order.refunds.size === 0) return out;
    const invoice = await this.deps.firstInvoice(orderId);
    let jobs: { jobs: Job[]; absorbed: Absorbed[] };
    try {
      jobs = await this.#jobs(em, orderId, order, invoice, 'invoice_issued');
    } catch (error) {
      // A switched-off `invoices` is a presence answer: the caller reports it.
      rethrowIfModuleDisabled(error);
      // The lines or the order unreadable: nothing is asked for, and every
      // case that waits is reported, to be issued by an operator.
      for (const refund of order.refunds.values()) {
        const rc = order.cases.get(refund.returnCaseId)!;
        if (isPending(rc, refund, invoice, 'invoice_issued')) out.failed.push({ returnCaseId: rc.id, code: codeOf(error) });
      }
      return out;
    }
    const results = await this.#issue(jobs.jobs, jobs.absorbed, 'invoice_issued', options);
    for (const [caseId, result] of results) {
      if (result.outcome === 'issued') out.issued.push({ returnCaseId: caseId, invoiceId: result.invoiceId, number: result.number });
      else if (result.outcome === 'failed') out.failed.push({ returnCaseId: caseId, code: result.code });
    }
    return out;
  }

  /**
   * The operator's *Issue corrective invoice* on a case whose correction waits
   * or failed, under the order's returns lock, as a settlement and an issuance
   * hold it. It issues every document the case takes part in — its own, and
   * the return correction that carries a complaint (Q-B). An issued one
   * answers as it is; with no VAT invoice yet the case goes on waiting. A
   * refusal is recorded `failed` and then answered, so the operator reads why.
   */
  async issueForCase(caseId: string): Promise<ReturnCaseCorrectiveInvoice> {
    if (!isUuidShape(caseId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { id: caseId });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    if (rc.orderId == null) throw notPending();
    const orderId = rc.orderId;
    return this.#underOrderLock(orderId, async () => {
      // Read again under the lock: an issuance that held it may have issued it.
      const fresh = this.deps.emFactory();
      const order = await loadOrderRefunds(fresh, orderId);
      const refund = order.refunds.get(rc.id);
      if (!refund) throw notPending();
      if (refund.correctiveInvoiceOutcome === 'issued') {
        return { outcome: 'issued', invoiceId: refund.correctiveInvoiceId ?? null };
      }
      const invoice = await this.deps.firstInvoice(orderId);
      if (!invoice) {
        // Still no VAT invoice: the correction is issued straight after it,
        // whatever was recorded before 0.117.0 (Q-6) — except a refused
        // parcel's, whose goods stay off that invoice (issue #2787).
        const legacy = LEGACY_BEFORE_INVOICE.includes(refund.correctiveInvoiceOutcome) && rc.deliveryRefused !== true;
        if (WAITING.includes(refund.correctiveInvoiceOutcome) || legacy) {
          return { outcome: 'awaiting_invoice', invoiceId: null };
        }
        throw notPending();
      }
      const { jobs, absorbed, manualCorrection } = await this.#jobs(fresh, orderId, order, invoice, 'operator', rc.id);
      if (manualCorrection.includes(rc.id)) {
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_CORRECTION_MANUAL_REQUIRED,
          "This order's VAT invoice was issued without the line this case would correct, so its correction must be issued manually.",
          { returnCaseId: rc.id, invoiceId: invoice.id },
        );
      }
      if (!isPending(rc, refund, invoice, 'operator')) throw notPending();
      const results = await this.#issue(jobs, absorbed, 'operator', {});
      const result = results.get(rc.id);
      if (!result || result.outcome === 'waiting') return { outcome: 'awaiting_invoice', invoiceId: null };
      if (result.outcome === 'failed') throw result.error;
      return { outcome: 'issued', invoiceId: result.invoiceId };
    });
  }

  /**
   * Issue #3412 — the operator enters the document that stands in for a
   * correction still to be issued: nothing is issued for the case any more.
   * Entered again, it corrects the number or the date.
   */
  async replaceForCase(caseId: string, document: CorrectionReplacement): Promise<ReturnCaseCorrectiveInvoice> {
    if (!isUuidShape(caseId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await this.deps.emFactory().findOne(ReturnCase, { id: caseId });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    if (document.date > isoDay(new Date(), await this.deps.resolveTimeZone(rc.salesChannelId))) {
      throw correctionWaiverRefused(rc, 'future_date');
    }
    if (rc.orderId == null) throw correctionWaiverRefused(rc, 'not_to_issue');
    const orderId = rc.orderId;
    return this.#underOrderLock(orderId, async () => {
      const refund = (await loadOrderRefunds(this.deps.emFactory(), orderId)).refunds.get(rc.id);
      if (refund?.correctiveInvoiceOutcome !== 'failed' && refund?.correctiveInvoiceOutcome !== 'replaced') {
        throw correctionWaiverRefused(rc, 'not_to_issue');
      }
      await this.deps.commandBus.run<void>(
        makeRecordCorrectiveInvoiceCommand({
          returnCaseId: rc.id,
          refundId: refund.id,
          next: { outcome: 'replaced', document },
          trigger: 'operator',
        }),
      );
      return { outcome: 'replaced', invoiceId: null, replacedBy: document };
    });
  }

  /** Runs `work` while no settlement and no issuance of the order does; refused as retryable after {@link LOCK_TIMEOUT}. */
  async #underOrderLock<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const connection = this.deps.emFactory().getConnection();
    return connection.transactional(async (lock) => {
      await connection.execute(`select set_config('lock_timeout', ?, true)`, [LOCK_TIMEOUT], 'all', lock);
      try {
        await connection.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(orderId)], 'all', lock);
      } catch (err) {
        if ((err as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw err;
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_SETTLEMENT_IN_PROGRESS,
          'Another return of this order is being settled. Try again in a moment.',
          { orderId },
        );
      }
      return work();
    });
  }

  /**
   * The documents to ask for: the plan of the cases settled before the first
   * invoice, then a case of its own for each one settled after it that waits.
   * `only`: the operator's case — just the documents it takes part in.
   */
  async #jobs(
    em: EntityManager,
    orderId: string,
    order: OrderRefunds,
    invoice: FirstInvoice | null,
    mode: Mode,
    only?: string,
  ): Promise<{ jobs: Job[]; absorbed: Absorbed[]; manualCorrection: string[] }> {
    const caseIds = [...order.refunds.keys()];
    const items = (await em.find(ReturnCaseItem, { returnCaseId: { $in: caseIds } }, { orderBy: { id: 'asc' } })).filter(
      (it): it is ReturnCaseItem & { orderItemId: string } => it.orderItemId != null,
    );
    const context = await this.deps.orderContext.getReturnContext(orderId);
    if (!context) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    const first = order.cases.get(caseIds[0]!)!;
    const timeZone = await this.deps.resolveTimeZone(first.salesChannelId);
    const refundOrder = refundOrderOf(context);
    const allCases = [...order.cases.values()];
    const withheldOf = (rc: ReturnCase) =>
      withheldOnReturnLines({
        order: refundOrder,
        caseId: rc.id,
        cases: allCases.map((c) => ({
          id: c.id,
          kind: c.kind,
          resolutionType: c.resolutionType ?? null,
          statusCode: c.statusCode,
          resolvedAt: c.resolvedAt ?? null,
        })),
        items,
      });

    const before = (refund: Refund) => !invoice || refund.createdAt.getTime() < invoice.issuedAt.getTime();
    // Issue #2787 — a parcel refused and never delivered, settled before the
    // first VAT invoice: that invoice left its goods off, and nothing corrects
    // them. It takes no part in the plan, and a line the invoice lists is
    // shorter by what it took (so "returned in full" is judged against it).
    const ordered = new Map(context.lines.map((l) => [l.orderItemId, l.purchasedQty] as const));
    const refusedBefore = new Set(
      [...order.refunds.values()]
        .filter((refund) => before(refund) && order.cases.get(refund.returnCaseId)!.deliveryRefused === true)
        .map((refund) => refund.returnCaseId),
    );
    for (const it of items.filter((i) => refusedBefore.has(i.returnCaseId))) {
      const left = ordered.get(it.orderItemId);
      if (left !== undefined) ordered.set(it.orderItemId, left - it.quantity);
    }
    const planCases: PlanCase[] = [];
    const after: Job[] = [];
    for (const refund of [...order.refunds.values()].sort(byCreation)) {
      const rc = order.cases.get(refund.returnCaseId)!;
      if (refusedBefore.has(rc.id)) continue;
      const pending = isPending(rc, refund, invoice, mode);
      // Issue #2787 (PR 3) — what the settlement stored of a deduction beats
      // the replay, which only a line settled before 0.117.0 needs: a fee.
      let replayed: Map<string, string> | undefined;
      const replay = (id: string) => (replayed ??= withheldOf(rc)).get(id) ?? '0.00';
      const lines = items
        .filter((it) => it.returnCaseId === rc.id)
        .map((it) => {
          const deduction = rc.kind === 'return' ? storedDeduction(it, () => replay(it.id)) : null;
          return {
            orderItemId: it.orderItemId,
            productName: it.productName,
            quantity: it.quantity,
            approved: approvedAmount(it.approvedRefundAmount),
            discount: rc.kind === 'return' ? returnedLineDiscount(it.defaultDiscountAmount) : '0.00',
            withheld: deduction?.amount ?? '0.00',
            ...(deduction ? { deductionKind: deduction.kind } : {}),
            ...(rc.kind === 'return' && it.deductionReason ? { deductionReason: it.deductionReason } : {}),
          };
        });
      if (before(refund)) {
        planCases.push({
          id: rc.id,
          kind: rc.kind,
          orderId,
          currency: rc.currency,
          rmaNumber: rc.rmaNumber ?? null,
          resolvedAt: rc.resolvedAt ?? null,
          refund: {
            id: refund.id,
            amount: refund.amount,
            createdAt: refund.createdAt,
            pending,
            final: !pending && refund.correctiveInvoiceOutcome !== 'issued',
          },
          lines,
          deliveryRefund: rc.approvedDeliveryRefund,
          surchargeRefund: rc.approvedSurchargeRefund,
        });
      } else if (pending && (!only || only === rc.id)) {
        // Settled after the invoice, its correction refused: its own document, as the settlement asked for it.
        after.push({
          owner: { rc, refund, pending },
          input: buildCorrectionInput({
            rc: {
              id: rc.id,
              kind: rc.kind,
              orderId,
              currency: rc.currency,
              rmaNumber: rc.rmaNumber ?? null,
              deliveryRefused: rc.deliveryRefused === true,
            },
            lines: lines.map((l) => ({ ...l, amount: Number(l.approved) })),
            total: Number(refund.amount),
            deliveryRefund: rc.approvedDeliveryRefund,
            surchargeRefund: rc.approvedSurchargeRefund,
            agreedAt: rc.resolvedAt ?? refund.createdAt,
            timeZone,
          }),
        });
      }
    }

    const plan = planPreInvoiceCorrections({ cases: planCases, orderedQuantities: ordered, timeZone });
    let documents = plan.documents.filter((d) => d.pending);
    if (only) {
      // The documents the case takes part in: its own, those that carry it,
      // and, through the complaints they carry, theirs — so a complaint folded
      // into two returns is recorded once, on all of them.
      const involved = new Set([only]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const d of documents) {
          const ids = [d.caseId, ...d.carries.map((k) => k.caseId)];
          if (ids.some((id) => involved.has(id)) && ids.some((id) => !involved.has(id))) {
            for (const id of ids) involved.add(id);
            grew = true;
          }
        }
      }
      documents = documents.filter((d) => involved.has(d.caseId) || d.carries.some((k) => involved.has(k.caseId)));
    }
    const owner = (caseId: string) => {
      const rc = order.cases.get(caseId)!;
      const refund = order.refunds.get(caseId)!;
      return { rc, refund, pending: isPending(rc, refund, invoice, mode) };
    };
    const issuedOwners = new Set(documents.map((d) => d.caseId));
    const absorbed = plan.absorbed
      .filter((a) => a.carriedBy.some((id) => issuedOwners.has(id)) || (a.ownDocument && issuedOwners.has(a.caseId)))
      .map((a) => ({ ...a, rc: order.cases.get(a.caseId)!, refund: order.refunds.get(a.caseId)! }));
    return {
      jobs: [...documents.map((d) => ({ owner: owner(d.caseId), input: d.input })), ...after],
      absorbed,
      manualCorrection: plan.manualCorrection,
    };
  }

  /**
   * Ask for each document, in order, and record each refund's outcome: an
   * owner's when its document answers, a complaint another document carries
   * once all of its documents have (`failed` if any of them was refused).
   * Every case's failure is its own: the run goes on.
   */
  async #issue(
    jobs: readonly Job[],
    absorbed: readonly Absorbed[],
    trigger: CorrectiveInvoiceTrigger,
    options: AggregateCommandOptions,
  ): Promise<Map<string, DocumentResult>> {
    const documents = new Map<string, DocumentResult>();
    const results = new Map<string, DocumentResult>();
    const carried = new Set(absorbed.map((a) => a.caseId));
    for (const job of jobs) {
      let doc: DocumentResult;
      if (job.input.lines.length === 0 && job.input.charges === undefined) {
        // Nothing to credit — a money case with no goods line and no charge,
        // which only rows written past the API can be (review of #2806): never
        // asked for, since the corrective path would issue an empty document.
        const error = nothingToCredit(job.owner.rc.id);
        doc = { outcome: 'failed', code: error.code, error };
        documents.set(job.owner.rc.id, doc);
        if (job.owner.pending && !carried.has(job.owner.rc.id)) {
          results.set(job.owner.rc.id, await this.#settle(job.owner.rc, job.owner.refund, doc, trigger, options));
        }
        continue;
      }
      try {
        const result = await this.deps.correctiveInvoice.createCorrection(job.input);
        // Still no VAT invoice to correct: nothing changes, it goes on waiting.
        doc = result.issued ? { outcome: 'issued', invoiceId: result.invoiceId, number: result.number } : { outcome: 'waiting' };
      } catch (error) {
        // A switched-off `invoices` is a presence answer, never a failed correction.
        rethrowIfModuleDisabled(error);
        // Narrow on purpose: the invoice this correction follows is already
        // issued and stands (issue #2754). The refusal is recorded on the
        // refund, where an operator issues the correction again.
        doc = { outcome: 'failed', code: codeOf(error), error };
      }
      documents.set(job.owner.rc.id, doc);
      if (!job.owner.pending || carried.has(job.owner.rc.id)) continue;
      results.set(job.owner.rc.id, await this.#settle(job.owner.rc, job.owner.refund, doc, trigger, options));
    }
    for (const a of absorbed) {
      const own = a.ownDocument ? documents.get(a.caseId) : undefined;
      const carriers = a.carriedBy.map((id) => documents.get(id)).filter((d): d is DocumentResult => d !== undefined);
      const all = [...(own ? [own] : []), ...carriers];
      if (all.length === 0) continue;
      const failed = all.find((d) => d.outcome === 'failed');
      const issued = (own ?? carriers[0])!;
      const doc: DocumentResult = failed ?? (all.some((d) => d.outcome === 'waiting') ? { outcome: 'waiting' } : issued);
      results.set(a.caseId, await this.#settle(a.rc, a.refund, doc, trigger, options, a.carriedBy));
    }
    return results;
  }

  /** Record what a document did for one refund; a recording that fails is that case's failure. */
  async #settle(
    rc: ReturnCase,
    refund: Refund,
    doc: DocumentResult,
    trigger: CorrectiveInvoiceTrigger,
    options: AggregateCommandOptions,
    includedInReturnCaseIds?: readonly string[],
  ): Promise<DocumentResult> {
    if (doc.outcome === 'waiting') return doc;
    const next: RecordCorrectiveInvoiceInput['next'] =
      doc.outcome === 'issued' ? { outcome: 'issued', invoiceId: doc.invoiceId } : { outcome: 'failed' };
    try {
      await this.deps.commandBus.run<void>(
        withCallerOptions<void>(
          makeRecordCorrectiveInvoiceCommand({
            returnCaseId: rc.id,
            refundId: refund.id,
            next,
            trigger,
            ...(includedInReturnCaseIds ? { includedInReturnCaseIds } : {}),
          }),
          options,
        ),
      );
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // The outcome not recorded: reported as this case's failure, never the
      // invoice's (review of #2756). A refusal keeps its own code.
      return doc.outcome === 'failed' ? doc : { outcome: 'failed', code: codeOf(error), error };
    }
    return doc;
  }
}

/** A complaint whose money other documents carry, with its rows. */
type Absorbed = PlanAbsorbed & { rc: ReturnCase; refund: Refund };

/** Whether a refund's correction is still to be issued, as `mode` reads it. */
function isPending(rc: ReturnCase, refund: Refund, invoice: FirstInvoice | null, mode: Mode): boolean {
  const outcome = refund.correctiveInvoiceOutcome;
  if (WAITING.includes(outcome)) return true;
  // Issue #2787 — a refused parcel's `not_due` is final, never a legacy outcome.
  if (rc.deliveryRefused === true) return false;
  if (outcome === 'not_due' && rc.kind === 'complaint') return true;
  if (!LEGACY_BEFORE_INVOICE.includes(outcome)) return false;
  // Before 0.117.0's first invoice only: the issuance that follows it corrects them.
  return mode === 'invoice_issued' && (!invoice || refund.createdAt.getTime() < invoice.issuedAt.getTime());
}

const byCreation = (a: Refund, b: Refund) =>
  a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The order's cases with a refund, each with its latest one. */
async function loadOrderRefunds(em: EntityManager, orderId: string): Promise<OrderRefunds> {
  const cases = await em.find(ReturnCase, { orderId });
  if (cases.length === 0) return { cases: new Map(), refunds: new Map() };
  const rows = await em.find(Refund, { returnCaseId: { $in: cases.map((c) => c.id) } }, { orderBy: { createdAt: 'asc', id: 'asc' } });
  const refunds = new Map<string, Refund>();
  for (const row of [...rows].sort(byCreation)) refunds.set(row.returnCaseId, row);
  return { cases: new Map(cases.filter((c) => refunds.has(c.id)).map((c) => [c.id, c])), refunds };
}

/** The code a failed correction is reported with: the refusal's own, else `INTERNAL`. */
function codeOf(error: unknown): string {
  return error instanceof HttpError ? error.code : ERROR_CODES.INTERNAL;
}

/**
 * A correction that would credit nothing (review of #2806). Every case filed
 * against an order has a line naming its order line (`lines` is `min(1)`), and
 * a charge is refunded only by the case completing a withdrawal, which has its
 * goods; so this is a row written past the API. It stays `failed` until the
 * case is repaired, and is then issued from it.
 */
function nothingToCredit(returnCaseId: string): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_CORRECTION_NO_LINES,
    'This case has a refund but no product line and refunds no charge, so its corrective invoice would credit nothing.',
    { returnCaseId },
  );
}

function notPending(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.INVALID_TRANSITION,
    'This case has no corrective invoice waiting to be issued.',
    { code: 'corrective_invoice_not_pending' },
  );
}
