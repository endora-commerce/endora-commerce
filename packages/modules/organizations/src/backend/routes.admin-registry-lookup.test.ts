import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { validatorCompiler } from '@fastify/type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import type { RegistryLookupResult } from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import {
  ADMIN_REGISTRY_LOOKUP_PATH,
  ADMIN_REGISTRY_LOOKUP_RATE_LIMIT,
  registerAdminRegistryLookupRoutes,
} from './routes.admin-registry-lookup.js';

/**
 * *Fetch company data* on the admin *New organization* form — the route's own
 * logic over a fake lookup: the exact answer in the form's field names without
 * the registration ticket, and the per-administrator ceiling. The permission
 * gate, the other statuses and the validation refusal are proven against the
 * composed app in `backend/test/contract/organizations/registry-lookup.contract.test.ts`.
 */

const FOUND: RegistryLookupResult = {
  status: 'found',
  lookupId: 'A'.repeat(43),
  normalizedTaxId: '5260250995',
  country: 'PL',
  source: 'gus',
  company: {
    legalName: 'Firma Testowa Sp. z o.o.',
    registeredAddress: { street: 'ul. Rejestrowa 12/3', postalCode: '00-950', city: 'Warszawa', country: 'PL' },
    regon: '123456785',
    vatStatus: 'active',
    activityStatus: 'active',
  },
  fetchedAt: '2026-12-28T10:00:00.000Z',
};

let app: FastifyInstance | null = null;

async function appWith(answer: RegistryLookupResult, calls: unknown[]): Promise<FastifyInstance> {
  const instance = Fastify();
  instance.setValidatorCompiler(validatorCompiler);
  await instance.register(rateLimit, { global: false });
  instance.decorateRequest('actor', null as never);
  instance.addHook('onRequest', async (request) => {
    (request as unknown as { actor: unknown }).actor = {
      kind: 'admin',
      adminUserId: String(request.headers['x-admin'] ?? 'admin-1'),
    };
  });
  await registerAdminRegistryLookupRoutes(instance, {
    requireAdmin: (() => async () => undefined) as unknown as RequireAdminFactory,
    lookupService: () => ({
      lookup: async (input) => {
        calls.push(input);
        return answer;
      },
    }),
  });
  app = instance;
  return instance;
}

function post(server: FastifyInstance, payload: Record<string, unknown>, admin = 'admin-1') {
  return server.inject({ method: 'POST', url: ADMIN_REGISTRY_LOOKUP_PATH, headers: { 'x-admin': admin }, payload });
}

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('POST /api/v1/admin/organizations/registry-lookup', () => {
  it('answers a found company in the form fields, without the registration ticket, uncached', async () => {
    const calls: unknown[] = [];
    const server = await appWith(FOUND, calls);
    const res = await post(server, { taxId: '526-025-09-95', country: 'pl' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      data: {
        status: 'found',
        normalizedTaxId: '5260250995',
        country: 'PL',
        source: 'gus',
        company: {
          name: 'Firma Testowa Sp. z o.o.',
          street: 'ul. Rejestrowa 12/3',
          postalCode: '00-950',
          city: 'Warszawa',
          country: 'PL',
          vatStatus: 'active',
          activityStatus: 'active',
        },
      },
    });
    expect(calls).toEqual([{ taxId: '526-025-09-95', country: 'PL' }]);
  });

  it('refuses an administrator past the ceiling with 429 while another one is still served', async () => {
    const calls: unknown[] = [];
    const server = await appWith(FOUND, calls);
    for (let i = 0; i < ADMIN_REGISTRY_LOOKUP_RATE_LIMIT.max; i += 1) {
      expect((await post(server, { taxId: '5260250995', country: 'PL' }, 'admin-busy')).statusCode).toBe(200);
    }
    expect((await post(server, { taxId: '5260250995', country: 'PL' }, 'admin-busy')).statusCode).toBe(429);
    expect((await post(server, { taxId: '5260250995', country: 'PL' }, 'admin-other')).statusCode).toBe(200);
    expect(calls).toHaveLength(ADMIN_REGISTRY_LOOKUP_RATE_LIMIT.max + 1);
  });
});
