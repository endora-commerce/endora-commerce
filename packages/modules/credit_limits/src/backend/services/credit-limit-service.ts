import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { LockMode } from '@mikro-orm/core';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { CreditLimit } from '../entities/credit-limit.entity.js';
import { CreditLimitReservation } from '../entities/credit-limit-reservation.entity.js';
import { CreditLimitReturnTopup } from '../entities/credit-limit-return-topup.entity.js';
import type {
  CreditTopupInput,
  CreditTopupResult,
  LowerDebtResult,
  OrganizationInheritancePort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ERROR_CODES, compareDecimals, moneyDifference, moneySum, isUuidShape } from '@endora-commerce/contracts';
import { availableCredit, coversAmount, creditAmount } from './credit-money.js';

/**
 * CreditLimitService (T214) — implements the contract documented in
 * specs/001-b2b-platform-foundation/contracts/credit_limits.contract.md.
 *
 * - reserve: SELECT … FOR UPDATE on the credit_limits row to serialise
 *   concurrent placers (R-10, SC-011 zero-silent-breach). Returns a
 *   discriminated-union result instead of throwing — the caller (place-order
 *   path) maps `LIMIT_INSUFFICIENT` to a 409 response.
 * - releaseByOrder: idempotent — second call for the same order returns
 *   { ok: false, code: 'ALREADY_RELEASED' } rather than re-crediting.
 *
 * Both methods may be called inside an outer transaction or alone; the
 * service's `tx` factory parameter lets the caller pass its own EM.
 */

export interface CreditLimitEvents extends Record<string, EventBase> {
  'credit_limit.granted.v1': EventBase & { organizationId: string; amount: number };
  'credit_limit.adjusted.v1': EventBase & { organizationId: string; amount: number };
  'credit_limit.revoked.v1': EventBase & { organizationId: string };
  'credit_limit.reserved.v1': EventBase & {
    organizationId: string;
    orderId: string;
    amount: number;
  };
  'credit_limit.released.v1': EventBase & {
    organizationId: string;
    orderId: string;
    amount: number;
    reason: string;
  };
}
export type CreditLimitEventBus = EventBus<CreditLimitEvents>;

export type ReserveResult =
  | { ok: true; reservationId: string; availableAmountAfter: number }
  | { ok: false; code: 'LIMIT_INSUFFICIENT'; availableAmount: number }
  | { ok: false; code: 'CREDIT_LIMIT_NOT_GRANTED' }
  | { ok: false; code: 'CURRENCY_MISMATCH' };

export type ReleaseResult =
  | { ok: true; reservationId: string; availableAmountAfter: number }
  | { ok: false; code: 'RESERVATION_NOT_FOUND' | 'ALREADY_RELEASED' };

export type AdjustResult =
  | { ok: true; limit: CreditLimit }
  | { ok: false; code: 'ADJUSTMENT_BELOW_ACTIVE' };

/**
 * What `creditFromReturn` answers (D-91): the port's answer, plus the one fact
 * the port does not carry — whether an earlier call already settled the case. A
 * repeat is `alreadyApplied: true`, which is what keeps the audit row and the
 * domain event to one per return case.
 */
export interface CreditFromReturnResult extends CreditTopupResult {
  alreadyApplied: boolean;
}

/** A return being settled, as this module needs it. */
type SettledReturn = CreditTopupInput;

/** What one return did here: two-place decimal strings. */
interface ReturnOutcome {
  readonly already: boolean;
  /** Taken off what is owed for the order. */
  readonly lowered: string;
  /** Added to the limit. */
  readonly raised: string;
  /** Neither: a refund pays it out, a credit leaves it to the operator. */
  readonly left: string;
  /** The limit after it, when the organization holds one and the return is a credit. */
  readonly granted?: string;
  readonly reservationId?: string;
  /** Another rest than the one expected: nothing was written. */
  readonly unexpected?: true;
}

/** With what the caller expects to be left to pay out, when it knows (issue #3395). */
type ExpectedReturn = SettledReturn & { readonly expectedRemainder?: string };

const remainderOf = (amount: string | number, lowered: string, raised: string): string =>
  moneyDifference(amount, moneySum([lowered, raised]));

/** Whether this very call raised the limit, which is what `credit_limit.adjusted.v1` announces. */
const raisedNow = (outcome: ReturnOutcome): boolean => !outcome.already && compareDecimals(outcome.raised, 0) > 0;

export class CreditLimitService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly events: CreditLimitEventBus,
    /**
     * Feature 054 — when injected, `adjust` runs through the Command Bus so the
     * mutation is audited co-transactionally (Principle XIII). Optional: existing
     * tests construct this service without a bus and keep the legacy (unaudited)
     * path, which stays byte-identical.
     */
    private readonly commandBus?: CommandBus,
    /**
     * Feature 056 — organizations-owned resolution port. When injected, a
     * descendant with no own `CreditLimit` row transacts against the nearest
     * ancestor's per the effective mode (shared_pool / independent_default).
     * Absent ⇒ flat behavior (byte-for-byte the pre-feature single-org path).
     */
    private readonly inheritance?: OrganizationInheritancePort,
  ) {}

  async getForOrganization(organizationId: string): Promise<CreditLimit | null> {
    const em = this.emFactory();
    if (!isUuidShape(organizationId)) return null;
    const own = await em.findOne(CreditLimit, { organizationId });
    if (own || !this.inheritance) return own;
    // Feature 056 — fall back to the nearest ancestor holding a limit. The owner
    // may lie outside the caller's tenant scope, so the org filter is disabled
    // for this resolution read (the reserve/enforcement path is separate).
    const { ownerOrgId } = await this.inheritance.creditOwner(organizationId);
    if (!ownerOrgId || ownerOrgId === organizationId) return null;
    return em.findOne(
      CreditLimit,
      { organizationId: ownerOrgId },
      { filters: { org: false } },
    );
  }

  /**
   * One page of credit limits, newest grant first, and the total across every
   * page (issue #1664). `id` breaks a `createdAt` tie, or a page boundary could
   * repeat a row and skip another. No `limit` reads the whole list.
   */
  async listPage(page: { offset: number; limit?: number }): Promise<{ rows: CreditLimit[]; total: number }> {
    const [rows, total] = await this.emFactory().findAndCount(
      CreditLimit,
      {},
      {
        orderBy: { createdAt: 'desc', id: 'asc' },
        offset: page.offset,
        ...(page.limit === undefined ? {} : { limit: page.limit }),
      },
    );
    return { rows, total };
  }

  async listActiveReservations(creditLimitId: string): Promise<CreditLimitReservation[]> {
    const em = this.emFactory();
    return em.find(CreditLimitReservation, { creditLimitId, status: 'active' });
  }

  async grant(input: {
    organizationId: string;
    grantedAmount: number;
    currency: string;
    grantedByAdminUserId?: string;
  }): Promise<CreditLimit> {
    // Feature 054 — audited path via the Command Bus (one co-transactional audit
    // row + the event on commit). Legacy fallback for bus-less constructions.
    if (this.commandBus) return this.commandBus.run(this.#grantCommand(input));
    const em = this.emFactory();
    const limit = this.#applyGrant(em, input);
    await em.flush();
    this.#emitGranted(input);
    return limit;
  }

  #grantCommand(input: {
    organizationId: string;
    grantedAmount: number;
    currency: string;
    grantedByAdminUserId?: string;
  }): Command<CreditLimit> {
    return {
      action: 'credit_limit.grant',
      objectType: 'credit_limit',
      objectId: input.organizationId,
      run: async ({ em }) => {
        const limit = this.#applyGrant(em, input);
        return {
          result: limit,
          // Names, never values (#470, D-288): the amount and the Organization
          // are the tenant's; the audit log is read without Organization reach.
          after: { changedFields: ['currency', 'grantedAmount'] },
        };
      },
      event: () => ({
        eventName: 'credit_limit.granted.v1',
        payload: {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          organizationId: input.organizationId,
          amount: input.grantedAmount,
        },
      }),
    };
  }

  /**
   * Pure grant write on the given em — creates the row (auto-persisted via
   * MikroORM `persistOnCreate`; no explicit flush), no event. The caller's
   * transaction (Command Bus) or explicit `flush` commits it.
   */
  #applyGrant(
    em: EntityManager,
    input: { organizationId: string; grantedAmount: number; currency: string; grantedByAdminUserId?: string },
  ): CreditLimit {
    return em.create(CreditLimit, {
      organizationId: input.organizationId,
      grantedAmount: creditAmount(input.grantedAmount),
      currency: input.currency,
      ...(input.grantedByAdminUserId !== undefined
        ? { grantedByAdminUserId: input.grantedByAdminUserId }
        : {}),
    });
  }

  #emitGranted(input: { organizationId: string; grantedAmount: number }): void {
    this.events.emit('credit_limit.granted.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: input.organizationId,
      amount: input.grantedAmount,
    });
  }

  async adjust(input: {
    organizationId: string;
    grantedAmount: number;
    allowOverAllocation?: boolean;
  }): Promise<AdjustResult> {
    // Feature 054 — audited path: the Command Bus records the mutation
    // co-transactionally and dispatches the event on commit.
    if (this.commandBus) {
      return this.commandBus.run(this.#adjustCommand(input));
    }
    // Legacy fallback (no bus injected — e.g. unit tests): unaudited, but
    // byte-identical to the pre-054 behavior.
    // The event is emitted once the transaction has returned, never from
    // inside its callback: outside an event scope the bus runs subscribers at
    // once, so an adjustment whose commit then failed would already have been
    // announced — to the webhook delivery bridge among others.
    const em = this.emFactory();
    const result = await em.transactional(async (tx) => (await this.#applyAdjust(tx, input)).result);
    if (result.ok) this.#emitAdjusted(input);
    return result;
  }

  /** The `adjust` write expressed as a Command (audited via the bus). */
  #adjustCommand(input: {
    organizationId: string;
    grantedAmount: number;
    allowOverAllocation?: boolean;
  }): Command<AdjustResult> {
    return {
      action: 'credit_limit.adjust',
      objectType: 'credit_limit',
      objectId: input.organizationId,
      run: async ({ em }) => {
        const r = await this.#applyAdjust(em, input);
        if (!r.result.ok) {
          // No mutation happened → commit without an audit row.
          return { result: r.result, skipAudit: true };
        }
        return { result: r.result, before: r.before ?? null, after: r.after ?? null };
      },
      event: (result) =>
        result.ok
          ? {
              eventName: 'credit_limit.adjusted.v1',
              payload: {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                organizationId: input.organizationId,
                amount: input.grantedAmount,
              },
            }
          : undefined,
    };
  }

  /**
   * Pure adjust write on the given em — no audit, no event. Returns the caller
   * result plus the before/after snapshot for auditing. The pessimistic lock and
   * over-allocation guard are preserved exactly.
   */
  async #applyAdjust(
    em: EntityManager,
    input: { organizationId: string; grantedAmount: number; allowOverAllocation?: boolean },
  ): Promise<{
    result: AdjustResult;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  }> {
    const limit = await em.findOne(
      CreditLimit,
      { organizationId: input.organizationId },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );
    if (!limit) {
      // Caller maps to 404; we don't have a separate "not granted" code in
      // this enum — the route will translate.
      throw new Error('CREDIT_LIMIT_NOT_GRANTED');
    }
    const reservedSum = await this.#sumActiveReservations(em, limit.id);
    if (!input.allowOverAllocation && compareDecimals(input.grantedAmount, reservedSum) < 0) {
      return { result: { ok: false, code: 'ADJUSTMENT_BELOW_ACTIVE' } };
    }
    const previous = limit.grantedAmount;
    limit.grantedAmount = creditAmount(input.grantedAmount);
    // Names, never values (#470): which field changed, not from what to what.
    const after = { changedFields: previous === limit.grantedAmount ? [] : ['grantedAmount'] };
    return { result: { ok: true, limit }, after };
  }

  /**
   * Settle a return as credit, **once per return case** (D-91).
   *
   * What is still owed for the order goes down first, and only the rest — what
   * the customer has paid — raises the limit (issue #3377): raising it by an
   * unpaid amount would grant credit for goods nobody paid for.
   *
   * The settlement ordering law attempts every external effect before it writes
   * any state, so a refusal from a later step leaves a case an admin can settle
   * again, and the retry arrives here with the same `returnCaseId`. Both writes
   * and the `credit_limit_return_topups` row commit in one Command, and the
   * unique index on `return_case_id` settles two concurrent retries.
   */
  async creditFromReturn(input: SettledReturn): Promise<CreditFromReturnResult> {
    const outcome = await this.#settleReturn(input, 'credit');
    return {
      applied: compareDecimals(outcome.left, 0) === 0,
      alreadyApplied: outcome.already,
      lowered: outcome.lowered,
      ...(outcome.granted !== undefined ? { availableAmountAfter: Number(outcome.granted) } : {}),
    };
  }

  /**
   * Take a refunded return off what is still owed for the order, once per return
   * case (issue #3377). Answers what that covered, and what is left to pay out.
   * Another rest than `expectedRemainder` changes nothing (issue #3395).
   */
  async lowerDebtFromReturn(input: SettledReturn & { expectedRemainder?: string }): Promise<LowerDebtResult> {
    const { lowered, left, unexpected } = await this.#settleReturn(input, 'refund');
    return { lowered, remainder: left, ...(unexpected ? { unexpected } : {}) };
  }

  async #settleReturn(input: ExpectedReturn, resolution: 'credit' | 'refund'): Promise<ReturnOutcome> {
    if (this.commandBus) return this.commandBus.run(this.#settleReturnCommand(input, resolution));
    // Legacy fallback (no bus injected — e.g. unit tests): the same write,
    // unaudited, in the same single transaction.
    // Emitted after the commit, for the reason given in `adjust`.
    const em = this.emFactory();
    const outcome = await em.transactional((tx) => this.#applyReturn(tx, input, resolution));
    if (raisedNow(outcome)) this.#emitAdjusted({ organizationId: input.organizationId, grantedAmount: Number(outcome.granted) });
    return outcome;
  }

  #settleReturnCommand(input: ExpectedReturn, resolution: 'credit' | 'refund'): Command<ReturnOutcome> {
    return {
      action: `credit_limit.${resolution}_from_return`,
      objectType: 'credit_limit',
      objectId: input.organizationId,
      run: async ({ em }) => {
        const outcome = await this.#applyReturn(em, input, resolution);
        const changedFields = [
          ...(compareDecimals(outcome.raised, 0) > 0 ? ['grantedAmount'] : []),
          ...(compareDecimals(outcome.lowered, 0) > 0 ? ['reservationAmount'] : []),
        ];
        // Nothing moved: the case was settled before, nothing is owed, or the
        // organization holds no limit. Commit without an audit row, as `adjust` does.
        if (outcome.already || outcome.unexpected || changedFields.length === 0) return { result: outcome, skipAudit: true };
        return {
          result: outcome,
          before: null,
          // Names, never values (#470): ids and field names, no amount.
          after: {
            changedFields,
            returnCaseId: input.returnCaseId,
            ...(outcome.reservationId ? { reservationId: outcome.reservationId } : {}),
          },
        };
      },
      event: (outcome) =>
        raisedNow(outcome)
          ? {
              eventName: 'credit_limit.adjusted.v1',
              payload: {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                organizationId: input.organizationId,
                amount: Number(outcome.granted),
              },
            }
          : undefined,
    };
  }

  /**
   * Pure write on the given em — no audit, no event. Locks in the order
   * `releaseByOrder` does, the reservation before the limit, and reads the row
   * of the case only under them, so a repeat waits and then sees it.
   *
   * No lock on the limit for the debt alone: lowering a reservation only frees
   * credit, and a placement that has just summed the reservations saw less.
   */
  async #applyReturn(em: EntityManager, input: ExpectedReturn, resolution: 'credit' | 'refund'): Promise<ReturnOutcome> {
    const reservation = input.owedOrderId
      ? await em.findOne(
          CreditLimitReservation,
          { orderId: input.owedOrderId },
          { orderBy: { createdAt: 'desc' }, lockMode: LockMode.PESSIMISTIC_WRITE },
        )
      : null;
    const limit =
      resolution === 'credit'
        ? await em.findOne(CreditLimit, { organizationId: input.organizationId }, { lockMode: LockMode.PESSIMISTIC_WRITE })
        : null;

    const settled = await em.findOne(
      CreditLimitReturnTopup,
      { returnCaseId: input.returnCaseId },
      // As `CreditTopupReadService`: filtered, a related payer's row would read as absent.
      { filters: { org: false } },
    );
    if (settled) {
      if (settled.resolution !== resolution) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, `This return was already settled as a ${settled.resolution}.`, {
          returnCaseId: input.returnCaseId,
        });
      }
      return {
        already: true,
        lowered: settled.reservationLowered,
        raised: settled.limitRaised,
        left: remainderOf(settled.amount, settled.reservationLowered, settled.limitRaised),
        ...(limit ? { granted: limit.grantedAmount } : {}),
      };
    }

    const owed = reservation?.status === 'active' && reservation.currency === input.currency ? reservation.amount : '0';
    const lowered = creditAmount(compareDecimals(owed, input.amount) < 0 ? owed : input.amount);
    // Under the lock on the reservation: a payment for the order releases it.
    if (input.expectedRemainder !== undefined && compareDecimals(moneyDifference(input.amount, lowered), input.expectedRemainder) !== 0) {
      return { already: false, lowered, raised: '0.00', left: moneyDifference(input.amount, lowered), unexpected: true };
    }
    if (reservation && compareDecimals(lowered, 0) > 0) {
      reservation.amount = moneyDifference(reservation.amount, lowered);
      if (compareDecimals(reservation.amount, 0) === 0) {
        reservation.status = 'released';
        reservation.releasedAt = new Date();
        reservation.releasedReason = 'returned';
      }
    }

    // No limit to raise is a declared outcome, not a failure: the settlement
    // records `pending_manual` and an operator settles it out of band.
    const paid = moneyDifference(input.amount, lowered);
    const raised = limit ? paid : '0.00';
    if (limit) limit.grantedAmount = creditAmount(moneySum([limit.grantedAmount, raised]));

    if (compareDecimals(lowered, 0) > 0 || compareDecimals(raised, 0) > 0) {
      em.persist(
        em.create(CreditLimitReturnTopup, {
          returnCaseId: input.returnCaseId,
          organizationId: input.organizationId,
          amount: creditAmount(input.amount),
          currency: input.currency,
          resolution,
          reservationId: compareDecimals(lowered, 0) > 0 ? reservation!.id : null,
          reservationLowered: lowered,
          limitRaised: raised,
        }),
      );
    }
    return {
      already: false,
      lowered,
      raised,
      left: remainderOf(input.amount, lowered, raised),
      ...(limit ? { granted: limit.grantedAmount } : {}),
      ...(compareDecimals(lowered, 0) > 0 ? { reservationId: reservation!.id } : {}),
    };
  }

  /**
   * Takes back what {@link lowerDebtFromReturn} did for a case whose rest was
   * certainly not paid out (issue #3395), so the case can be settled another way.
   * A reservation the return itself ended is active again only while the order is
   * still owed; one that was paid off or cancelled since stays released.
   */
  async restoreDebtFromReturn(input: { organizationId: string; returnCaseId: string; owedOrderId?: string | null }): Promise<void> {
    if (!this.commandBus) {
      await this.emFactory().transactional((tx) => this.#restoreDebt(tx, input));
      return;
    }
    await this.commandBus.run(this.restoreDebtFromReturnCommand(input));
  }

  /** {@link restoreDebtFromReturn} as a Command, for `returns` to run as a child of its own (issue #3342). */
  restoreDebtFromReturnCommand(input: { organizationId: string; returnCaseId: string; owedOrderId?: string | null }): Command<void> {
    return {
      action: 'credit_limit.refund_from_return_undone',
      objectType: 'credit_limit',
      objectId: input.organizationId,
      run: async ({ em }) => {
        const reservationId = await this.#restoreDebt(em, input);
        if (!reservationId) return { result: undefined, skipAudit: true };
        return {
          result: undefined,
          before: null,
          after: { changedFields: ['reservationAmount'], returnCaseId: input.returnCaseId, reservationId },
        };
      },
    };
  }

  /** The reservation given back, or `null` when the case lowered none. Locks as `#applyReturn` does. */
  async #restoreDebt(em: EntityManager, input: { returnCaseId: string; owedOrderId?: string | null }): Promise<string | null> {
    const find = () =>
      em.findOne(CreditLimitReturnTopup, { returnCaseId: input.returnCaseId, resolution: 'refund' }, { filters: { org: false }, refresh: true });
    const seen = await find();
    if (!seen?.reservationId) return null;
    const reservation = await em.findOneOrFail(
      CreditLimitReservation,
      { id: seen.reservationId },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );
    const settled = await find();
    if (!settled) return null;
    const endedByReturn = reservation.status === 'released' && reservation.releasedReason === 'returned';
    if (reservation.status === 'active' || (endedByReturn && input.owedOrderId === reservation.orderId)) {
      reservation.amount = moneySum([reservation.amount, settled.reservationLowered]);
      reservation.status = 'active';
      reservation.releasedAt = null;
      reservation.releasedReason = null;
    }
    em.remove(settled);
    return reservation.id;
  }

  #emitAdjusted(input: { organizationId: string; grantedAmount: number }): void {
    this.events.emit('credit_limit.adjusted.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: input.organizationId,
      amount: input.grantedAmount,
    });
  }

  async reserve(input: {
    organizationId: string;
    orderId: string;
    amount: number;
    currency: string;
    /**
     * The order-placement transaction. **Required** since D-94.5: the one
     * caller always passed it, and the optional shape is what let this method
     * double as a standalone transaction — a lie about the seam.
     * `credit_limit_reservations_order_fk` (`on delete restrict`) means the
     * reservation row cannot exist before the order does, and the
     * `PESSIMISTIC_WRITE` this takes on the organization's credit row has to
     * be held until placement commits or credit is consumed for an order that
     * rolled back.
     */
    tx: EntityManager;
  }): Promise<ReserveResult> {
    // `reserve` runs inside the caller's order-placement transaction — since
    // D-94.5 that is structural rather than conditional, because `tx` is
    // required — and is a system operation, not an admin action; the credit movement
    // is captured by the credit_limit.reserved.v1 event and the reservation row,
    // not the admin audit log. The exemption itself sits on `#reserveFlat` and
    // `#reserveInherited`, which are where the write is — a marker here guarded
    // nothing, and since D-89(c) the staleness half says so instead of counting
    // it as a live exemption.
    return this.inheritance
      ? this.#reserveInherited(input.tx, input)
      : this.#reserveFlat(input.tx, input);
  }

  /** Pre-feature flat reservation — locks the org's own row (unchanged). */
  async #reserveFlat(
    em: EntityManager,
    input: { organizationId: string; orderId: string; amount: number; currency: string },
  ): Promise<ReserveResult> {
    // command-coverage-ignore: reservation path invoked by reserve() inside the
    // caller's order-placement transaction — a system operation, not an admin
    // action. The credit movement is captured by the credit_limit.reserved.v1
    // event and the reservation row, not the admin audit log.
    const limit = await em.findOne(
      CreditLimit,
      { organizationId: input.organizationId },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );
    if (!limit) return { ok: false, code: 'CREDIT_LIMIT_NOT_GRANTED' as const };
    if (limit.currency !== input.currency) {
      return { ok: false, code: 'CURRENCY_MISMATCH' as const };
    }
    const reservedSum = await this.#sumActiveReservations(em, limit.id);
    const available = availableCredit(limit.grantedAmount, reservedSum);
    if (!coversAmount(available, input.amount)) {
      return { ok: false, code: 'LIMIT_INSUFFICIENT' as const, availableAmount: Number(available) };
    }
    const reservation = em.create(CreditLimitReservation, {
      creditLimitId: limit.id,
      orderId: input.orderId,
      reservingOrganizationId: input.organizationId,
      amount: creditAmount(input.amount),
      currency: input.currency,
      status: 'active',
    });
    await em.persist(reservation).flush();
    this.#emitReserved(input);
    return {
      ok: true,
      reservationId: reservation.id,
      availableAmountAfter: Number(availableCredit(available, input.amount)),
    };
  }

  /**
   * Feature 056 — inherited reservation. Resolves the owning ancestor-or-self
   * (`creditOwner`) and the effective mode:
   *   - shared_pool: FOR-UPDATE lock on the OWNER's row; `available = granted −
   *     Σ active reservations against the owner row` (every subtree reservation
   *     references the owner row, so this sums the whole subtree). Concurrent
   *     draws serialize on the one owner row → zero double-spend (SC-004).
   *   - independent_default: lock the owner's row but sum only THIS descendant's
   *     active reservations (via `reserving_organization_id`, this module's own
   *     record of who drew each one), so each branch draws its full inherited
   *     amount without affecting siblings.
   *
   * A root org with its own limit is its own owner (shared_pool default), which
   * collapses to the flat behavior byte-for-byte.
   */
  async #reserveInherited(
    em: EntityManager,
    input: { organizationId: string; orderId: string; amount: number; currency: string },
  ): Promise<ReserveResult> {
    // command-coverage-ignore: reservation path invoked by reserve() inside the
    // caller's order-placement transaction — a system operation, not an admin
    // action. The credit movement is captured by the credit_limit.reserved.v1
    // event and the reservation row, not the admin audit log.
    const { ownerOrgId, mode } = await this.inheritance!.creditOwner(input.organizationId);
    if (!ownerOrgId) return { ok: false, code: 'CREDIT_LIMIT_NOT_GRANTED' as const };

    // Lock the owning ancestor's row FOR UPDATE. Raw SQL bypasses the @OrgScoped
    // filter (the owner may lie outside the reserving descendant's tenant scope)
    // and gives precise lock control on the money path.
    const ownerRows = (await em.getConnection().execute(
      `select "id", "granted_amount", "currency" from "credit_limits"
         where "organization_id" = ? for update`,
      [ownerOrgId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string; granted_amount: string; currency: string }>;
    const owner = ownerRows[0];
    if (!owner) return { ok: false, code: 'CREDIT_LIMIT_NOT_GRANTED' as const };
    if (owner.currency !== input.currency) {
      return { ok: false, code: 'CURRENCY_MISMATCH' as const };
    }

    const reservedSum =
      mode === 'shared_pool'
        ? await this.#sumReservationsForLimit(em, owner.id)
        : await this.#sumReservationsForOrg(em, input.organizationId, owner.currency);
    const available = availableCredit(owner.granted_amount, reservedSum);
    if (!coversAmount(available, input.amount)) {
      return { ok: false, code: 'LIMIT_INSUFFICIENT' as const, availableAmount: Number(available) };
    }

    const reservation = em.create(CreditLimitReservation, {
      creditLimitId: owner.id,
      orderId: input.orderId,
      reservingOrganizationId: input.organizationId,
      amount: creditAmount(input.amount),
      currency: input.currency,
      status: 'active',
    });
    await em.persist(reservation).flush();
    this.#emitReserved(input);
    return {
      ok: true,
      reservationId: reservation.id,
      availableAmountAfter: Number(availableCredit(available, input.amount)),
    };
  }

  #emitReserved(input: { organizationId: string; orderId: string; amount: number }): void {
    this.events.emit('credit_limit.reserved.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: input.organizationId,
      orderId: input.orderId,
      amount: input.amount,
    });
  }

  /** Σ active reservations against a credit_limits row (transaction-scoped). */
  async #sumReservationsForLimit(em: EntityManager, creditLimitId: string): Promise<string> {
    const rows = (await em.getConnection().execute(
      `select coalesce(sum(amount), 0) as total
         from credit_limit_reservations
         where credit_limit_id = ? and status = 'active'`,
      [creditLimitId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ total: string | number | null }>;
    return String(rows[0]?.total ?? '0');
  }

  /**
   * Σ active reservations consumed by a specific organization in the currency
   * of the limit it draws on, for the independent_default mode: one drawn on
   * another limit before a move or a merge may be in another currency.
   * Transaction-scoped.
   *
   * Reads `reserving_organization_id`, this module's own record of who drew the
   * credit. Until feature 075 it joined `orders` for the same value — a read
   * of another module's table, taken on the money path with a
   * `PESSIMISTIC_WRITE` held on the owner's credit row, for a figure `reserve`
   * is handed by its caller and writes onto the reservation row itself.
   */
  async #sumReservationsForOrg(em: EntityManager, organizationId: string, currency: string): Promise<string> {
    const rows = (await em.getConnection().execute(
      `select coalesce(sum(amount), 0) as total
         from credit_limit_reservations
         where status = 'active' and reserving_organization_id = ? and currency = ?`,
      [organizationId, currency],
      'all',
      em.getTransactionContext(),
    )) as Array<{ total: string | number | null }>;
    return String(rows[0]?.total ?? '0');
  }

  async releaseByOrder(input: {
    orderId: string;
    reason: 'invoice_paid' | 'order_cancelled' | 'admin_revocation';
  }): Promise<ReleaseResult> {
    // command-coverage-ignore: releaseByOrder is an automatic system operation
    // (invoice-paid / order-cancelled / admin-revocation) captured by the
    // credit_limit.released.v1 event and the reservation row, not the admin audit
    // log. It also runs in its own pessimistic-lock transaction.
    const em = this.emFactory();
    return em.transactional(async (tx) => {
      const reservation = await tx.findOne(
        CreditLimitReservation,
        { orderId: input.orderId },
        { orderBy: { createdAt: 'desc' }, lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!reservation) return { ok: false, code: 'RESERVATION_NOT_FOUND' as const };
      if (reservation.status !== 'active') {
        return { ok: false, code: 'ALREADY_RELEASED' as const };
      }
      const limit = await tx.findOne(
        CreditLimit,
        { id: reservation.creditLimitId },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      reservation.status = 'released';
      reservation.releasedAt = new Date();
      reservation.releasedReason = input.reason;
      await tx.flush();

      const reservedSum = limit ? await this.#sumActiveReservations(tx, limit.id) : '0';
      const granted = limit ? limit.grantedAmount : '0';

      this.events.emit('credit_limit.released.v1', {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        organizationId: limit?.organizationId ?? '',
        orderId: input.orderId,
        amount: Number(reservation.amount),
        reason: input.reason,
      });
      return {
        ok: true,
        reservationId: reservation.id,
        availableAmountAfter: Number(availableCredit(granted, reservedSum)),
      };
    });
  }

  /**
   * Σ active reservations against a credit_limits row — transaction-scoped, like
   * its two feature-056 siblings below.
   *
   * `em.execute`, not `em.getConnection().execute`: a connection carries no
   * transaction context. `releaseByOrder` flips the reservation to `released`
   * and flushes *inside* its transaction before asking this question, so read on
   * a pooled connection the sum still counted the reservation it had just
   * freed — every release understated `availableAmountAfter` by exactly the
   * amount released (issue #207).
   * `test/integration/credit_limits/release-reads-its-transaction.test.ts` is
   * that case.
   */
  async #sumActiveReservations(em: EntityManager, creditLimitId: string): Promise<string> {
    const rows = await em.execute<{ total: string | number | null }[]>(
      `select coalesce(sum(amount), 0) as total
       from credit_limit_reservations
       where credit_limit_id = ? and status = 'active'`,
      [creditLimitId],
    );
    return String(rows[0]?.total ?? '0');
  }
}
