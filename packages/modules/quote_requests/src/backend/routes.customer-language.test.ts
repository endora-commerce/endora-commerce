import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  getResolvedChannel: () => ({ id: 'channel-de' }),
}));

import type { RfqService } from './services/rfq-service.js';
import { registerQuoteRequestsCustomerRoutes } from './routes.customer.js';

/**
 * Issue #2557 — a buyer's quote request detail and its conversion to an order
 * are answered in the request's translation language, whichever language is
 * enabled: the store's name (and the `409 RFQ_CHANNEL_MISMATCH` sentence that
 * names it) is read in `de` for a German reader, not narrowed to English.
 */

const REQUEST_ID = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER = {
  kind: 'customer',
  customerAccountId: 'c-1',
  organizationId: 'o-1',
  organizationRoleId: null,
};

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

async function buildApp(language: string): Promise<{ asked: string[] }> {
  const asked: string[] = [];
  const rfqService = {
    getForCustomer: async (_id: string, _ctx: unknown, options: { language?: string }) => {
      asked.push(`detail:${String(options.language)}`);
      return { id: REQUEST_ID, version: 1 };
    },
    convertToOrder: async (
      _id: string,
      _ctx: unknown,
      _channelId: string,
      options: { language?: string },
    ) => {
      asked.push(`convert:${String(options.language)}`);
      return { cartId: 'cart-1' };
    },
  } as unknown as RfqService;
  app = Fastify();
  // The routes' Zod schemas are not this test's subject: bodies and params pass through as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.decorateRequest('actor', null as never);
  app.decorateRequest('responseLanguage', async () => language);
  app.addHook('onRequest', async (request) => {
    (request as unknown as { actor: unknown }).actor = CUSTOMER;
  });
  await registerQuoteRequestsCustomerRoutes(app, {
    rfqService,
    requireCustomer: async () => undefined,
    resolveCustomerContext: async () => ({}) as never,
    organizationPermissions: () => ({ assert: async () => undefined }) as never,
  });
  await app.ready();
  return { asked };
}

describe('quote request replies — the language the store is named in', () => {
  it('reads the detail in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    const res = await app!.inject({ method: 'GET', url: `/api/v1/quote-requests/${REQUEST_ID}` });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual(['detail:de']);
  });

  it('converts to an order in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    const res = await app!.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${REQUEST_ID}/convert-to-order`,
    });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual(['convert:de']);
  });

  it('keeps Polish as before', async () => {
    const { asked } = await buildApp('pl');
    await app!.inject({ method: 'GET', url: `/api/v1/quote-requests/${REQUEST_ID}` });
    expect(asked).toEqual(['detail:pl']);
  });
});
