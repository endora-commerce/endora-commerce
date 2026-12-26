import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import {
  creditLimitViewSchema,
  type OrderReadPort,
  type OrderRecord,
  type OrganizationDetailsPort,
  type OrganizationPermissionPort,
  type PaidOrderReadPort,
} from '@endora-commerce/contracts';
import { registerCreditLimitsRoutes } from './routes.js';
import type { CreditLimitService } from './services/credit-limit-service.js';
import type { CreditLimit } from './entities/credit-limit.entity.js';
import type { CreditLimitReservation } from './entities/credit-limit-reservation.entity.js';

/**
 * Issue #3383 — an order a related buyer placed on this Organization's credit limit belongs to
 * the buyer's Organization, so `orders`' tenant-scoped read does not return it and the payer's
 * table showed the start of its database id. Its number and its buyer come from `orders`'
 * `paidOrderReadPort`, asked only for the orders the first read did not return.
 */
const PAYER = '00000000-0000-4000-8000-0000000000aa';
const ME = '00000000-0000-4000-8000-0000000000b1';
const OWN_ORDER = '00000000-0000-4000-8000-0000000000c1';
const PAID_ORDER = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000c9';

const LIMIT = {
  id: '11111111-0000-4000-8000-000000000001',
  organizationId: PAYER,
  grantedAmount: '1000.00',
  currency: 'PLN',
  createdAt: new Date('2026-08-17T10:00:00.000Z'),
} as unknown as CreditLimit;

function reservation(orderId: string, amount: string): CreditLimitReservation {
  return { orderId, amount, createdAt: new Date('2026-10-01T00:00:00.000Z') } as CreditLimitReservation;
}

type PaidNumbers = Pick<PaidOrderReadPort, 'numbersByIds'> | undefined;

async function build(
  reservations: CreditLimitReservation[],
  holds: boolean,
  paid: 'port' | 'none' = 'port',
): Promise<{ app: FastifyInstance; paidCalls: Array<{ payer: string; ids: string[] }> }> {
  const paidCalls: Array<{ payer: string; ids: string[] }> = [];
  const own = {
    id: OWN_ORDER,
    businessId: 'ORD-0001-2026',
    organizationId: PAYER,
    placedByCustomerAccountId: ME,
  } as OrderRecord;
  const paidOrderReadPort: PaidNumbers =
    paid === 'port'
      ? {
          numbersByIds: async (payer, ids) => {
            paidCalls.push({ payer, ids: [...ids] });
            return ids.includes(PAID_ORDER) ? [{ id: PAID_ORDER, businessId: '93', buyerName: 'Buyer X' }] : [];
          },
        }
      : undefined;
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerCreditLimitsRoutes(app, {
    creditLimitService: {
      getForOrganization: async () => LIMIT,
      listActiveReservations: async () => reservations,
    } as unknown as CreditLimitService,
    organizationDetailsPort: {} as OrganizationDetailsPort,
    organizationPermissionPort: { can: async () => holds } as unknown as OrganizationPermissionPort,
    orderReadPort: {
      findByIds: async (ids) => (ids.includes(OWN_ORDER) ? [own] : []),
    } as OrderReadPort,
    ...(paidOrderReadPort ? { paidOrderReadPort } : {}),
    requireCustomer: async () => {},
    requireAdmin: () => async () => {},
    resolveCustomerContext: () => ({ customerAccountId: ME, organizationId: PAYER }),
    resolveAdminUserId: () => ME,
  });
  await app.ready();
  return { app, paidCalls };
}

describe('GET /api/v1/me/credit-limit — orders a related buyer placed on this limit (issue #3383)', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function get(built: { app: FastifyInstance }) {
    app = built.app;
    const res = await built.app.inject({ method: 'GET', url: '/api/v1/me/credit-limit' });
    expect(res.statusCode, res.body).toBe(200);
    return creditLimitViewSchema.parse((res.json() as { data: unknown }).data);
  }

  it('shows a paid order with its number and its buyer, and an own order with no buyer', async () => {
    const built = await build([reservation(OWN_ORDER, '100.00'), reservation(PAID_ORDER, '250.00')], true);
    const data = await get(built);
    expect(data.activeReservations).toEqual([
      expect.objectContaining({ orderId: OWN_ORDER, orderBusinessId: 'ORD-0001-2026', placedByOrganizationName: null }),
      expect.objectContaining({ orderId: PAID_ORDER, orderBusinessId: '93', placedByOrganizationName: 'Buyer X' }),
    ]);
  });

  it('asks the paid-order read for the payer’s own id and only the orders the first read missed', async () => {
    const built = await build([reservation(OWN_ORDER, '100.00'), reservation(PAID_ORDER, '250.00'), reservation(GONE, '1.00')], true);
    const data = await get(built);
    expect(built.paidCalls).toEqual([{ payer: PAYER, ids: [PAID_ORDER, GONE] }]);
    expect(data.activeReservations.find((r) => r.orderId === GONE)).toMatchObject({ orderBusinessId: null, placedByOrganizationName: null });
  });

  it('asks nothing more when the first read returned every order', async () => {
    const built = await build([reservation(OWN_ORDER, '100.00')], true);
    await get(built);
    expect(built.paidCalls).toEqual([]);
  });

  it('leaves a paid order out for a member who reads only the orders they placed, keeping the totals', async () => {
    const built = await build([reservation(OWN_ORDER, '100.00'), reservation(PAID_ORDER, '250.00')], false);
    const data = await get(built);
    expect(data.activeReservations.map((r) => r.orderId)).toEqual([OWN_ORDER]);
    expect(data.activeReservationCount).toBe(2);
    expect(data.availableAmount).toBe(650);
    expect(built.paidCalls).toEqual([]);
  });

  it('answers null, not an error, when no paid-order read is composed', async () => {
    const built = await build([reservation(PAID_ORDER, '250.00')], true, 'none');
    const data = await get(built);
    expect(data.activeReservations).toEqual([
      expect.objectContaining({ orderId: PAID_ORDER, orderBusinessId: null, placedByOrganizationName: null }),
    ]);
  });
});
