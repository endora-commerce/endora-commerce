import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  completeStockSyncRequestSchema,
  startStockSyncRequestSchema,
  STOCK_SYNC_MAX_BATCHES,
  stockSyncBatchRequestSchema,
} from '@endora-commerce/contracts';
import type { StockSyncService } from './services/stock-sync-service.js';

/**
 * `/api/v1/external/inventory/stock-syncs` — the full stock synchronisation an
 * ERP pushes (`specs/219-erp-stock-sync/contracts/stock-sync-api.md`).
 *
 * Machine-to-machine only: every route is gated by `requireApiKey('inventory:write')`,
 * which `api_keys` owns, and an unbound key is the only kind that can hold the
 * scope (B2). Every answer — success and error alike — carries
 * `Cache-Control: private, no-store`, as `catalog`'s external namespace does.
 *
 * Thin: the session, the staging and the completion are `StockSyncService`'s.
 */
export type InventoryApiKeyGate = (
  scope: string,
) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

export interface InventoryExternalDeps {
  stockSyncService: StockSyncService;
  requireApiKey: InventoryApiKeyGate;
}

const SCOPE = 'inventory:write';

const syncParamsSchema = z.object({ syncId: z.string().min(1) });
const batchParamsSchema = z.object({
  syncId: z.string().min(1),
  batchNumber: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/, `batchNumber is an integer from 1 to ${STOCK_SYNC_MAX_BATCHES}.`)
    .transform(Number)
    .pipe(z.number().int().min(1).max(STOCK_SYNC_MAX_BATCHES)),
});

/** The key that made the request, when one did — recorded on the session and the audit entry. */
function apiKeyIdOf(request: FastifyRequest): string | null {
  const actor = (request as FastifyRequest & { actor?: unknown }).actor as
    | { kind: string; apiKeyId?: string | null }
    | undefined;
  return actor?.kind === 'api_key' ? (actor.apiKeyId ?? null) : null;
}

export async function registerInventoryExternalRoutes(
  app: FastifyInstance,
  deps: InventoryExternalDeps,
): Promise<void> {
  const { stockSyncService, requireApiKey } = deps;

  await app.register(async (external) => {
    external.addHook('onSend', async (_request, reply, payload) => {
      reply.header('cache-control', 'private, no-store');
      return payload;
    });

    external.post(
      '/api/v1/external/inventory/stock-syncs',
      { preHandler: requireApiKey(SCOPE), config: { request: { body: startStockSyncRequestSchema } } },
      async (request, reply) => {
        const body = startStockSyncRequestSchema.parse(request.body ?? {});
        const data = await stockSyncService.start(body, apiKeyIdOf(request));
        reply.status(201);
        return { data };
      },
    );

    external.put(
      '/api/v1/external/inventory/stock-syncs/:syncId/batches/:batchNumber',
      { preHandler: requireApiKey(SCOPE), config: { request: { body: stockSyncBatchRequestSchema } } },
      async (request) => {
        const params = batchParamsSchema.parse(request.params);
        const body = stockSyncBatchRequestSchema.parse(request.body ?? {});
        const data = await stockSyncService.stageBatch(params.syncId, params.batchNumber, body.items);
        return { data };
      },
    );

    external.post(
      '/api/v1/external/inventory/stock-syncs/:syncId/complete',
      { preHandler: requireApiKey(SCOPE), config: { request: { body: completeStockSyncRequestSchema } } },
      async (request) => {
        const params = syncParamsSchema.parse(request.params);
        const body = completeStockSyncRequestSchema.parse(request.body ?? {});
        const data = await stockSyncService.complete(params.syncId, body.batchCount, apiKeyIdOf(request));
        return { data };
      },
    );

    external.get(
      '/api/v1/external/inventory/stock-syncs/:syncId',
      { preHandler: requireApiKey(SCOPE) },
      async (request) => {
        const params = syncParamsSchema.parse(request.params);
        const data = await stockSyncService.status(params.syncId);
        return { data };
      },
    );
  });
}
