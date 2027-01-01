import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  isUuidShape,
  StockSettlementConfirmBodySchema,
  StockSettlementPrepareBodySchema,
  StockSettlementIdParamsSchema,
  StockSettlementItemsQuerySchema,
  type StockSettlement,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError, type RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { orgConstraintFor } from '@endora-commerce/platform/tenancy';
import { resolveAdminUserId } from './admin-operator.js';
import type { OrderStockSettlementApplyService } from './services/order-stock-settlement-apply-service.js';
import type { OrderStockSettlementPreviewService, StockSettlementRefusal } from './services/order-stock-settlement-preview-service.js';
import type { OrderStockSettlementReadService } from './services/order-stock-settlement-read-service.js';
import type { StockSettlementJobData } from './workers/stock-settlement-worker.js';

/**
 * Issue #3898, part 3 — the routes of the screen that settles the stock of orders sent before the
 * 0.118.0 upgrade.
 *
 *   - GET  /admin/orders/stock-settlement             the open settlement, else the newest, else `null`
 *   - POST /admin/orders/stock-settlement             opens a preview and queues its building (202)
 *   - GET  /admin/orders/stock-settlement/:id         a settlement: totals, applied, progress, reasons
 *   - GET  /admin/orders/stock-settlement/:id/items   its items, filtered by outcome, reason and state
 *   - POST /admin/orders/stock-settlement/:id/confirm "On hand is now the shelf count: free the reservation"
 *   - POST /admin/orders/stock-settlement/:id/apply   starts applying it and queues the batches (202)
 *   - POST /admin/orders/stock-settlement/:id/abandon closes a preview
 *
 * **Who.** Every route is gated by `inventory:write`: settling writes stock. This module co-declares
 * the code (D-173). An item names its order only for a reader who also holds `orders:read`. A
 * settlement covers the orders of every customer, so every route answers 403
 * `STOCK_SETTLEMENT_SCOPE_REFUSED` to an administrator who sees only some of them, whatever they hold.
 *
 * **Off.** Every route answers 503 `MODULE_DISABLED` while `inventory` is off; a start, a confirm and
 * an apply answer 409 `STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF` while the switch is off. A start asked
 * where no queue runs answers 503 `STOCK_SETTLEMENT_QUEUE_UNAVAILABLE` and opens nothing. A route
 * naming a settlement answers an unknown one with its 404 first, whatever the switch or the queue,
 * and an apply refuses a settlement in a state no apply starts from before it asks for the queue.
 */
export interface StockSettlementQueue {
  available(): boolean;
  enqueue(job: StockSettlementJobData): Promise<boolean>;
}

export interface StockSettlementRoutesDeps {
  readonly requireAdmin: RequireAdminFactory;
  readonly isPresent: (moduleId: string) => boolean;
  readonly previews: () => Pick<OrderStockSettlementPreviewService, 'open' | 'confirm' | 'abandon'>;
  readonly applies: () => Pick<OrderStockSettlementApplyService, 'begin'>;
  readonly reads: () => OrderStockSettlementReadService;
  readonly queue: () => StockSettlementQueue;
  /** The codes the acting admin holds. */
  readonly permissionsOf: (adminUserId: string) => Promise<readonly string[]>;
}

const notFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Stock settlement not found.');

/** The HTTP answer to a refusal of the services. */
function refusalError(refusal: StockSettlementRefusal): HttpError {
  switch (refusal.refused) {
    case 'inventory_off':
      return new ModuleDisabledError('inventory');
    case 'consume_on_sent_off':
      return new HttpError(409, ERROR_CODES.STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF, 'orders.stock.consume_on_sent is off.');
    case 'settlement_open':
      return new HttpError(409, ERROR_CODES.STOCK_SETTLEMENT_OPEN, 'Another stock settlement is open.', {
        settlementId: refusal.settlementId,
        status: refusal.status,
      });
    case 'not_previewed':
      if (refusal.status === null) return notFound();
      return new HttpError(409, ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED, 'The stock settlement is not previewed.', {
        status: refusal.status,
      });
    case 'not_open':
    case 'abandoned':
      return new HttpError(409, ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED, 'The stock settlement is not open.', {});
  }
}

export async function registerStockSettlementRoutes(app: FastifyInstance, deps: StockSettlementRoutesDeps): Promise<void> {
  const gate = deps.requireAdmin('inventory:write');

  // Asked first by every route: inventory there, and the whole shop in the administrator's reach.
  const settlementReachable = (): void => {
    if (!deps.isPresent('inventory')) throw new ModuleDisabledError('inventory');
    if (orgConstraintFor().kind !== 'all') {
      throw new HttpError(
        403,
        ERROR_CODES.STOCK_SETTLEMENT_SCOPE_REFUSED,
        'The stock settlement covers the orders of every customer, so only an administrator who sees every customer can open it.',
      );
    }
  };
  const settlementOf = async (id: string): Promise<StockSettlement> => {
    if (!isUuidShape(id)) throw notFound();
    const settlement = await deps.reads().byId(id);
    if (!settlement) throw notFound();
    return settlement;
  };
  const mayReadOrders = async (request: FastifyRequest): Promise<boolean> => {
    const adminUserId = resolveAdminUserId(request);
    if (adminUserId === null) return false;
    const held = await deps.permissionsOf(adminUserId);
    return held.includes('*') || held.includes('orders:read');
  };

  app.get('/api/v1/admin/orders/stock-settlement', { preHandler: gate }, async () => {
    settlementReachable();
    return { data: await deps.reads().current() };
  });

  app.post('/api/v1/admin/orders/stock-settlement', { preHandler: gate, config: { request: { body: StockSettlementPrepareBodySchema } } }, async (request, reply) => {
    settlementReachable();
    const queue = deps.queue();
    if (!queue.available()) {
      throw new HttpError(503, ERROR_CODES.STOCK_SETTLEMENT_QUEUE_UNAVAILABLE, 'No queue runs in this deployment.');
    }
    // Issue #3997 — `settlementId` carries on that preview only; without it, a first start.
    const { settlementId: continues } = StockSettlementPrepareBodySchema.parse(request.body ?? {});
    const opened = await deps.previews().open({ createdBy: resolveAdminUserId(request), ...(continues ? { continues } : {}) });
    if ('refused' in opened) throw refusalError(opened);
    await queue.enqueue({ kind: 'preview' });
    return reply.code(202).send({ data: opened });
  });

  app.get('/api/v1/admin/orders/stock-settlement/:id', { preHandler: gate, schema: { params: StockSettlementIdParamsSchema } }, async (request) => {
    settlementReachable();
    const { id } = StockSettlementIdParamsSchema.parse(request.params);
    return { data: await settlementOf(id) };
  });

  app.get(
    '/api/v1/admin/orders/stock-settlement/:id/items',
    { preHandler: gate, schema: { params: StockSettlementIdParamsSchema, querystring: StockSettlementItemsQuerySchema } },
    async (request) => {
      settlementReachable();
      const { id } = StockSettlementIdParamsSchema.parse(request.params);
      const query = StockSettlementItemsQuerySchema.parse(request.query);
      await settlementOf(id);
      const page = await deps.reads().items(id, query, { withOrders: await mayReadOrders(request) });
      return { data: page.items, pagination: { cursor: page.cursor, hasMore: page.hasMore, limit: query.limit }, total: page.total };
    },
  );

  app.post(
    '/api/v1/admin/orders/stock-settlement/:id/confirm',
    { preHandler: gate, schema: { params: StockSettlementIdParamsSchema, body: StockSettlementConfirmBodySchema } },
    async (request) => {
      settlementReachable();
      const { id } = StockSettlementIdParamsSchema.parse(request.params);
      const { itemIds } = StockSettlementConfirmBodySchema.parse(request.body);
      await settlementOf(id);
      const confirmed = await deps.previews().confirm(id, itemIds);
      if ('refused' in confirmed) throw refusalError(confirmed);
      return { data: { confirmed: confirmed.confirmed, settlement: await settlementOf(id) } };
    },
  );

  app.post(
    '/api/v1/admin/orders/stock-settlement/:id/apply',
    { preHandler: gate, schema: { params: StockSettlementIdParamsSchema } },
    async (request, reply) => {
      settlementReachable();
      const { id } = StockSettlementIdParamsSchema.parse(request.params);
      // What is asked of the settlement comes first: an unknown one is its 404, and one that no
      // apply could start is refused for its state. Only a settlement that could be applied cares
      // whether a queue runs. The start re-checks the state under the settlement's lock.
      const { status } = await settlementOf(id);
      if (status !== 'previewed' && status !== 'applying') throw refusalError({ refused: 'not_previewed', settlementId: id, status });
      const queue = deps.queue();
      if (!queue.available()) {
        throw new HttpError(503, ERROR_CODES.STOCK_SETTLEMENT_QUEUE_UNAVAILABLE, 'No queue runs in this deployment.');
      }
      const begun = await deps.applies().begin(id);
      if ('refused' in begun) throw refusalError(begun);
      await queue.enqueue({ kind: 'apply', settlementId: id });
      return reply.code(202).send({ data: begun });
    },
  );

  app.post(
    '/api/v1/admin/orders/stock-settlement/:id/abandon',
    { preHandler: gate, schema: { params: StockSettlementIdParamsSchema } },
    async (request) => {
      settlementReachable();
      const { id } = StockSettlementIdParamsSchema.parse(request.params);
      await settlementOf(id);
      const abandoned = await deps.previews().abandon(id);
      if ('refused' in abandoned) throw refusalError(abandoned);
      return { data: await settlementOf(id) };
    },
  );
}
