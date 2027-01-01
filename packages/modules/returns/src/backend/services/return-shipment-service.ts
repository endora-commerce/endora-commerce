import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { ReturnShipmentDto } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnShipment } from '../entities/return-shipment.entity.js';
import { RETURN_STATUS_RECEIVED } from '../domain/return-status-graph.js';
import type { ReturnTransitionService } from './return-transition-service.js';

export interface ReturnShipmentServiceDeps {
  emFactory: () => EntityManager;
  transitions: ReturnTransitionService;
  /** Both writes run through it (issue #2474, Constitution XIII). */
  commandBus: Pick<CommandBus, 'run'>;
}

/**
 * ReturnShipmentService — feature 046 (US6).
 *
 * Records inbound return shipments (customer → shop) and replacement shipments
 * (shop → customer) against a case. Receiving an inbound shipment drives the
 * case `authorized → received` (FR-024).
 *
 * Both writes are Commands (issue #2474): `return_shipment.create` and
 * `return_shipment.receive`, each recorded once by the Command Bus in the
 * write's own transaction. The case's move to `received` is the transition's own
 * Command, `return.status_changed`, run once the shipment is received — two
 * units of work, as before.
 */
export class ReturnShipmentService {
  constructor(private readonly deps: ReturnShipmentServiceDeps) {}

  /**
   * Resolve the case every method below is keyed on.
   *
   * `ReturnShipment` is `@TransitivelyScoped` through its case — no
   * organization column, no filter — so a read keyed on `returnCaseId` answers
   * for every case on the platform.
   * `ReturnCase` is `@OrgScoped`, so this read *is* the tenant boundary: an
   * assignment-scoped administrator gets nothing back and the caller stops.
   *
   * `create` has made this read since it was written, for its own reasons;
   * `listForCase` and `receive` had no reason of their own to make it, which is
   * exactly how they came to have none.
   */
  async #loadCase(em: EntityManager, caseId: string): Promise<ReturnCase> {
    if (!isUuidShape(caseId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id: caseId });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    return rc;
  }

  async listForCase(caseId: string): Promise<ReturnShipmentDto[]> {
    const em = this.deps.emFactory();
    await this.#loadCase(em, caseId);
    const rows = await em.find(ReturnShipment, { returnCaseId: caseId }, { orderBy: { createdAt: 'asc' } });
    return rows.map(toDto);
  }

  async create(
    caseId: string,
    input: {
      direction: 'inbound' | 'replacement';
      deliveryMethodId?: string | undefined;
      externalReference?: string | undefined;
    },
  ): Promise<ReturnShipmentDto> {
    // The case is resolved through the scoped read first: a case out of reach is a 404.
    await this.#loadCase(this.deps.emFactory(), caseId);
    // Built before the Command so its id is the audit entry's object.
    const shipment = Object.assign(new ReturnShipment(), {
      returnCaseId: caseId,
      direction: input.direction,
      deliveryMethodId: input.deliveryMethodId ?? null,
      externalReference: input.externalReference ?? null,
      status: 'pending' as const,
    });
    return this.deps.commandBus.run<ReturnShipmentDto>({
      action: 'return_shipment.create',
      objectType: OBJECT_TYPE,
      objectId: shipment.id,
      run: async ({ em }) => {
        await em.persist(shipment).flush();
        // Issue #905 — the proof that the goods were sent back, once.
        if (shipment.direction === 'inbound' && shipment.externalReference) {
          await em.nativeUpdate(ReturnCase, { id: caseId, returnProofAt: null }, { returnProofAt: shipment.createdAt });
        }
        return { result: toDto(shipment), before: null, after: { returnCaseId: caseId, direction: shipment.direction } };
      },
    });
  }

  /**
   * Mark an inbound shipment received and advance the case to `received`, unless it is
   * settled already.
   *
   * The case read comes first, and that ordering is the point rather than a
   * tidiness: the shipment row is flushed before the transition is attempted,
   * so a caller that reached the transition's own refusal had already written
   * `received` onto a case in an organization it cannot see, and been told 404.
   * Both ids on this route are the caller's, and neither entity carries a
   * filter.
   */
  async receive(caseId: string, shipmentId: string, adminUserId: string): Promise<ReturnShipmentDto> {
    const rc = await this.#loadCase(this.deps.emFactory(), caseId);
    if (!isUuidShape(shipmentId) || !isUuidShape(caseId)) throw shipmentNotFound();
    const shipment = await this.deps.commandBus.run<ReturnShipment>({
      action: 'return_shipment.receive',
      objectType: OBJECT_TYPE,
      objectId: shipmentId,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnShipment, { id: shipmentId, returnCaseId: caseId });
        if (!row) throw shipmentNotFound();
        row.status = 'received';
        await em.flush();
        if (row.direction === 'inbound') {
          await em.nativeUpdate(ReturnCase, { id: caseId, goodsReceivedAt: null }, { goodsReceivedAt: new Date() });
        }
        return { result: row, before: { status: 'pending' }, after: { status: 'received' } };
      },
    });
    // Issue #3824 — goods that arrive after the settlement are recorded, and the settled case keeps its status.
    if (shipment.direction === 'inbound' && rc.resolutionType == null) {
      await this.deps.transitions.apply(caseId, RETURN_STATUS_RECEIVED, {
        kind: 'admin',
        adminUserId,
        source: 'shipment',
      });
    }
    return toDto(shipment);
  }
}

const OBJECT_TYPE = 'return_shipment';

function shipmentNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return shipment not found.');
}

function toDto(s: ReturnShipment): ReturnShipmentDto {
  return {
    id: s.id,
    direction: s.direction,
    deliveryMethodId: s.deliveryMethodId ?? null,
    externalReference: s.externalReference ?? null,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
  };
}
