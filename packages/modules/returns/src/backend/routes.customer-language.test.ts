import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  getResolvedChannel: () => ({ id: 'channel-de', defaultCurrency: 'EUR' }),
}));

import type { ReturnCaseService } from './services/return-case-service.js';
import { registerReturnsCustomerRoutes, type ReturnsCustomerRoutesDeps } from './routes.customer.js';

/**
 * Issue #2557 — a buyer's returns replies are answered in the request's translation language,
 * whichever language is enabled on the Languages screen: the form's clauses, the status labels of
 * the list and the detail, the clause copy a filing stores and the detail a cancellation answers
 * are read in `de` for a German reader, not narrowed to English.
 */

const CASE_ID = '00000000-0000-4000-8000-0000000000c1';
const CUSTOMER = { kind: 'customer', customerAccountId: 'c-1', organizationId: 'o-1', organizationRoleId: null };

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

async function buildApp(language: string): Promise<{ asked: string[] }> {
  const asked: string[] = [];
  const caseService = {
    withOwnCase: (_id: string, customer: unknown, run: (customer: unknown) => unknown) => run(customer),
    listForCustomer: async (_customer: unknown, lang?: string) => {
      asked.push(`list:${String(lang)}`);
      return [];
    },
    getForCustomer: async (_id: string, _customer: unknown, lang?: string) => {
      asked.push(`detail:${String(lang)}`);
      return { id: CASE_ID };
    },
    cancelByCustomer: async (_id: string, _account: string, lang?: string) => {
      asked.push(`cancel:${String(lang)}`);
      return { id: CASE_ID };
    },
    createCase: async (_body: unknown, _customer: unknown, filing: { language: string }) => {
      asked.push(`create:${filing.language}`);
      return { created: true, detail: { id: CASE_ID } };
    },
  } as unknown as ReturnCaseService;
  const deps: ReturnsCustomerRoutesDeps = {
    caseService,
    commentService: {} as never,
    deliveryMethodService: {} as never,
    reasonService: {} as never,
    attachmentService: {} as never,
    requireCustomer: async () => undefined,
    resolveCustomerAccountId: () => 'c-1',
    organizationPermissions: () => ({ assert: async () => undefined, has: async () => true }) as never,
    formConfig: async ({ language: lang }) => {
      asked.push(`form:${lang}`);
      return {} as never;
    },
  };
  app = Fastify();
  // The routes' Zod schemas are not this test's subject: bodies and queries pass through as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.decorateRequest('actor', null as never);
  app.decorateRequest('responseLanguage', async () => language);
  app.addHook('onRequest', async (request) => {
    (request as unknown as { actor: unknown }).actor = CUSTOMER;
  });
  await registerReturnsCustomerRoutes(app, deps);
  await app.ready();
  return { asked };
}

describe('returns replies to a buyer — the language they are read in', () => {
  it('reads the form, the list, the detail and a cancellation in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    expect((await app!.inject({ method: 'GET', url: '/api/v1/returns/form-config?kind=complaint' })).statusCode).toBe(200);
    expect((await app!.inject({ method: 'GET', url: '/api/v1/returns' })).statusCode).toBe(200);
    expect((await app!.inject({ method: 'GET', url: `/api/v1/returns/${CASE_ID}` })).statusCode).toBe(200);
    expect((await app!.inject({ method: 'POST', url: `/api/v1/returns/${CASE_ID}/cancel` })).statusCode).toBe(200);
    expect(asked).toEqual(['form:de', 'list:de', 'detail:de', 'cancel:de']);
  });

  it('files a case with the clause copy in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/returns',
      payload: {
        orderId: '00000000-0000-4000-8000-0000000000d1',
        kind: 'return',
        lines: [{ orderItemId: '00000000-0000-4000-8000-0000000000e1', quantity: 1, reasonId: '00000000-0000-4000-8000-0000000000f1' }],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(asked).toEqual(['create:de']);
  });

  it('keeps Polish as before', async () => {
    const { asked } = await buildApp('pl');
    await app!.inject({ method: 'GET', url: '/api/v1/returns' });
    expect(asked).toEqual(['list:pl']);
  });
});
