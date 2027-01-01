import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ERROR_CODES, isUuidShape, keptCustomerNoteReadBodySchema, type KeptCustomerNoteReadResponse } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { Order } from './entities/order.entity.js';
import type { KeptCustomerNoteService } from './services/kept-customer-note-service.js';

/** Counted per administrator, so it runs after the permission check. */
const KEPT_NOTE_READ_RATE_LIMIT = {
  max: 10,
  timeWindow: '1 minute',
  hook: 'preHandler' as const,
  keyGenerator: (request: FastifyRequest): string => {
    const actor = request.actor;
    return `orders-kept-customer-note:${actor?.kind === 'admin' ? actor.adminUserId : request.ip}`;
  },
};

/**
 * Reading a customer's note that was put away (issue #3938), behind a permission no seeded role holds. The
 * order is read through the caller's scope first: one they may not see answers as one that does not exist.
 */
export async function registerKeptCustomerNoteRoutes(
  app: FastifyInstance,
  deps: {
    readonly emFactory: () => EntityManager;
    readonly notes: () => Pick<KeptCustomerNoteService, 'read'>;
    readonly requireAdmin: RequireAdminFactory;
  },
): Promise<void> {
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/kept-customer-note/read',
    {
      preHandler: deps.requireAdmin('order_customer_notes:read'),
      schema: { body: keptCustomerNoteReadBodySchema },
      // The host's limiter reads it. Cast, so that the plugin is no peer of this package for a type.
      config: { rateLimit: KEPT_NOTE_READ_RATE_LIMIT } as object,
    },
    async (request, reply) => {
      const { reason } = keptCustomerNoteReadBodySchema.parse(request.body);
      const { id } = request.params;
      const order = isUuidShape(id) ? await deps.emFactory().findOne(Order, { id }) : null;
      if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const answer: KeptCustomerNoteReadResponse = { data: { customerNote: await deps.notes().read(order, reason) } };
      return reply.header('Cache-Control', 'private, no-store').send(answer);
    },
  );
}
