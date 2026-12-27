import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { hasUnfinishedSettlement, settlementUnfinished } from '../domain/settlement-decision.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';

export interface ReturnDeliveryRefusedServiceDeps {
  commandBus: Pick<CommandBus, 'run'>;
  /** The configured status graph: a terminal status closes the case. */
  graphService: Pick<ReturnStatusGraphService, 'loadGraph'>;
}

/**
 * ReturnDeliveryRefusedService — issue #2787 (PR 2, accountant's ruling of
 * 2026-12-20).
 *
 * Nothing in the platform tells a parcel the buyer refused from one delivered
 * and sent back, and the two are taxed differently: a refused parcel was never
 * delivered, so there was no tax point. The operator says which, on the return
 * case, before settling it — *Parcel refused — never delivered*.
 *
 * The write is one Command, `return_case.delivery_refused.set` (Principle
 * XIII), whose audit entry records the flag before and after — a boolean,
 * `audit-state.md` list 1 — and nothing else of the case.
 *
 * The mark is what the settlement and the order's first VAT invoice are judged
 * by, so it is frozen once the case is settled, and a closed case, which can
 * never be settled, does not take it. A complaint is about goods that were
 * delivered, so it never takes it either.
 *
 * What is withheld on a line is classified at settlement (PR 3, D-4), so the
 * mark does not look at the amounts: the settlement refuses a fee on a refused
 * parcel ({@link withheldOnRefusedParcel}).
 */
export class ReturnDeliveryRefusedService {
  constructor(private readonly deps: ReturnDeliveryRefusedServiceDeps) {}

  /** Mark the case refused, or clear the mark. Saying what it already says writes nothing and records no entry. */
  async set(id: string, deliveryRefused: boolean): Promise<void> {
    // A malformed id names no case; PostgreSQL would answer it with a 500 (issue #753).
    if (!isUuidShape(id)) throw notFound();
    await this.deps.commandBus.run<void>({
      action: 'return_case.delivery_refused.set',
      objectType: 'return_case',
      objectId: id,
      run: async ({ em }) => {
        // The organisation-scoped load is the scope: a case out of reach is not found.
        const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!rc) throw notFound();
        if (rc.kind !== 'return') {
          throw new HttpError(
            422,
            ERROR_CODES.VALIDATION_FAILED,
            'Only a return can be marked as a refused parcel: a complaint is about goods that were delivered.',
            { code: 'delivery_refused_not_a_return' },
          );
        }
        if (rc.resolutionType) {
          throw new HttpError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            'The case is settled: whether its parcel was refused can no longer change.',
            { code: 'delivery_refused_frozen' },
          );
        }
        // Issue #2903 — the settlement was decided on what the mark says now.
        if (hasUnfinishedSettlement(rc)) throw settlementUnfinished(rc);
        if ((await this.deps.graphService.loadGraph()).isTerminal(rc.statusCode)) {
          throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, 'This case is closed, so whether its parcel was refused can no longer change.', {
            code: 'delivery_refused_closed',
          });
        }
        if (rc.deliveryRefused === deliveryRefused) return { result: undefined, skipAudit: true };
        const before = { deliveryRefused: rc.deliveryRefused };
        rc.deliveryRefused = deliveryRefused;
        await em.flush();
        return { result: undefined, before, after: { deliveryRefused: rc.deliveryRefused } };
      },
    });
  }
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

/**
 * Issue #2787 — an amount withheld on a refused parcel's line as a fee, or
 * with no kind (a fee): refused by the settlement before any money moves. A
 * refused parcel was never delivered, so there is no supply to charge a fee
 * with VAT on; what is withheld is damages, or a contractual penalty, for not
 * taking delivery, documented on a debit note (accountant's ruling of
 * 2026-12-21).
 */
export function withheldOnRefusedParcel(returnCaseItemId: string): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'A refused parcel can withhold only damages, documented on a debit note.',
    { code: 'delivery_refused_withheld', returnCaseItemId, allowedKinds: ['damages'] },
  );
}
