import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, roundHalfUp, isUuidShape } from '@endora-commerce/contracts';
import type { ReturnDeliveryMethodDto, ReturnShippingCostSetting } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnDeliveryMethod } from '../entities/return-delivery-method.entity.js';
import { returnShippingCost } from '../domain/return-cost.js';
import { customerOutsideOrganization } from './return-case-scope.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';

export interface ReturnDeliveryMethodServiceDeps {
  emFactory: () => EntityManager;
  graphService: ReturnStatusGraphService;
  /** Issue #3896 — `returns.return_shipping_cost_bearer` of a channel. */
  resolveReturnCostSetting: (salesChannelId: string) => Promise<ReturnShippingCostSetting>;
  /** Every write runs through it (issue #2474, Constitution XIII). */
  commandBus: Pick<CommandBus, 'run'>;
}

const OBJECT_TYPE = 'return_delivery_method';

/**
 * ReturnDeliveryMethodService — feature 046 (US6).
 *
 * CRUD for the allowed return delivery methods (with per-method return cost,
 * 0 = free/shop-paid) and selection of a method on a case, which resolves the
 * applied cost and the cost bearer from the free-return window (FR-021/022/023).
 *
 * Every write is a Command (issue #2474): `return_delivery_method.create`,
 * `.update` and `.delete` for the operator's configuration, which is
 * platform-global (`@GlobalEntity`) and so may record its cost (§5); and
 * `return_case.select_delivery_method` for the buyer's choice, about the case,
 * which names the method and the bearer and never the cost (§2, #470).
 */
export class ReturnDeliveryMethodService {
  constructor(private readonly deps: ReturnDeliveryMethodServiceDeps) {}

  async list(): Promise<ReturnDeliveryMethodDto[]> {
    const em = this.deps.emFactory();
    const rows = await em.find(ReturnDeliveryMethod, {}, { orderBy: { createdAt: 'asc' } });
    return rows.map(toDto);
  }

  async create(input: {
    deliveryMethodId: string;
    returnCost: number;
    currency: string;
    isActive?: boolean | undefined;
  }): Promise<ReturnDeliveryMethodDto> {
    // Built before the Command so its id is the audit entry's object.
    const row = Object.assign(new ReturnDeliveryMethod(), {
      deliveryMethodId: input.deliveryMethodId,
      returnCost: roundHalfUp(input.returnCost),
      currency: input.currency,
      isActive: input.isActive ?? true,
    });
    return this.deps.commandBus.run<ReturnDeliveryMethodDto>({
      action: 'return_delivery_method.create',
      objectType: OBJECT_TYPE,
      objectId: row.id,
      run: async ({ em }) => {
        await em.persist(row).flush();
        return {
          result: toDto(row),
          before: null,
          after: { deliveryMethodId: row.deliveryMethodId, returnCost: row.returnCost, currency: row.currency },
        };
      },
    });
  }

  async update(
    id: string,
    patch: {
      returnCost?: number | undefined;
      currency?: string | undefined;
      isActive?: boolean | undefined;
    },
  ): Promise<ReturnDeliveryMethodDto> {
    if (!isUuidShape(id)) throw methodNotFound();
    return this.deps.commandBus.run<ReturnDeliveryMethodDto>({
      action: 'return_delivery_method.update',
      objectType: OBJECT_TYPE,
      objectId: id,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnDeliveryMethod, { id });
        if (!row) throw methodNotFound();
        if (patch.returnCost !== undefined) row.returnCost = roundHalfUp(patch.returnCost);
        if (patch.currency !== undefined) row.currency = patch.currency;
        if (patch.isActive !== undefined) row.isActive = patch.isActive;
        await em.flush();
        return {
          result: toDto(row),
          before: null,
          after: { returnCost: row.returnCost, currency: row.currency, isActive: row.isActive },
        };
      },
    });
  }

  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) throw methodNotFound();
    await this.deps.commandBus.run<void>({
      action: 'return_delivery_method.delete',
      objectType: OBJECT_TYPE,
      objectId: id,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnDeliveryMethod, { id });
        if (!row) throw methodNotFound();
        const before = { deliveryMethodId: row.deliveryMethodId };
        await em.remove(row).flush();
        return { result: undefined, before, after: null };
      },
    });
  }

  /**
   * Apply an allowed return delivery method to a case and resolve cost + bearer.
   *
   * The buyer's write, so the Command Bus records it as the customer's, without
   * the request's network details (`specs/conventions/audit-state.md` §7).
   */
  async selectForCase(
    caseId: string,
    customerAccountId: string,
    returnDeliveryMethodId: string,
  ): Promise<{ appliedReturnCost: number; returnCostBearer: 'customer' | 'shop'; currency: string }> {
    if (!isUuidShape(caseId)) throw caseNotFound();
    // Read before the Command: a refusal writes and records nothing.
    const graph = await this.deps.graphService.loadGraph();
    return this.deps.commandBus.run({
      action: 'return_case.select_delivery_method',
      objectType: 'return_case',
      objectId: caseId,
      run: async ({ em }) => {
        const rc = await em.findOne(ReturnCase, { id: caseId, customerAccountId });
        if (!rc) throw caseNotFound();
        if (graph.isTerminal(rc.statusCode)) {
          throw new HttpError(409, ERROR_CODES.RETURN_CASE_CLOSED, 'The case is closed.', {
            returnCaseId: rc.id,
            statusCode: rc.statusCode,
          });
        }
        // An id of no method and an inactive method are one answer to the buyer:
        // the method they chose is not offered (issue #625).
        const method = isUuidShape(returnDeliveryMethodId)
          ? await em.findOne(ReturnDeliveryMethod, { id: returnDeliveryMethodId, isActive: true })
          : null;
        if (!method) {
          throw new HttpError(422, ERROR_CODES.RETURN_DELIVERY_METHOD_UNAVAILABLE, 'Return delivery method is not available.', {
            returnDeliveryMethodId,
          });
        }

        // Issue #3896 — what the case told its customer at filing stands; a case that told them
        // nothing records the bearer by the one rule the filing uses (`domain/return-cost.ts`).
        const bearer: 'customer' | 'shop' =
          rc.statedCostBearer ??
          returnShippingCost({
            kind: rc.kind,
            consumerWithdrawal: rc.consumerWithdrawal === true,
            freeReturnEligible: rc.freeReturnEligible,
            setting: await this.deps.resolveReturnCostSetting(rc.salesChannelId),
          }).recorded;
        rc.returnDeliveryMethodId = method.id;
        rc.appliedReturnCost = method.returnCost;
        rc.returnCostBearer = bearer;
        await em.flush();
        return {
          result: { appliedReturnCost: Number(method.returnCost), returnCostBearer: bearer, currency: method.currency },
          // A return case is an Organization's record: its entry names the method and the
          // bearer, never the amount (`specs/conventions/audit-state.md` §2, #470). The cost
          // is on the case, and the method's id leads to it.
          before: null,
          after: { returnDeliveryMethodId: method.id, returnCostBearer: bearer, ...customerOutsideOrganization() },
        };
      },
    });
  }
}

function methodNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return delivery method not found.');
}

function caseNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

function toDto(r: ReturnDeliveryMethod): ReturnDeliveryMethodDto {
  return {
    id: r.id,
    deliveryMethodId: r.deliveryMethodId,
    returnCost: Number(r.returnCost),
    currency: r.currency,
    isActive: r.isActive,
  };
}
