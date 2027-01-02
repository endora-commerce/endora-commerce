import { beforeEach, describe, expect, it, vi } from 'vitest';

const { currentSalesChannel, getResolvedChannel } = vi.hoisted(() => ({
  currentSalesChannel: vi.fn(() => ({ id: '4b1f0a2c-8e3d-4a7b-9c11-2f6d5e8a0b34' })),
  getResolvedChannel: vi.fn(() => ({
    id: '4b1f0a2c-8e3d-4a7b-9c11-2f6d5e8a0b34',
    defaultLanguage: 'en',
    languages: ['en', 'pl'],
  })),
}));

vi.mock('@endora-commerce/platform/kernel', () => ({ currentSalesChannel, getResolvedChannel }));

import { registerQuickOrderOneClickRoutes } from './routes.one-click.js';
import type { OneClickService } from './services/one-click-service.js';

const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';
const VARIANT_ID = '22222222-2222-4222-8222-222222222222';
const UNIT_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_ID = '4b1f0a2c-8e3d-4a7b-9c11-2f6d5e8a0b34';

type Handler = (request: unknown) => Promise<unknown>;

async function eligibilityHandler(service: OneClickService): Promise<Handler> {
  let handler: Handler | undefined;
  const app = {
    get: (_path: string, _options: unknown, routeHandler: Handler) => {
      handler = routeHandler;
    },
    post: () => undefined,
  };
  await registerQuickOrderOneClickRoutes(app as never, {
    service,
    requireCustomer: async () => undefined,
    resolveCustomerContext: () => ({ customerAccountId: 'customer-1', organizationId: 'org-1' }),
    organizationPermissions: () => ({}) as never,
  });
  if (!handler) throw new Error('eligibility handler was not registered');
  return handler;
}

function request(query: Record<string, unknown>) {
  return {
    query,
    headers: { 'accept-language': 'pl-PL' },
    actor: { kind: 'customer', organizationRoleId: 'role-1' },
    responseLanguage: vi.fn(async () => 'pl'),
  };
}

beforeEach(() => {
  currentSalesChannel.mockClear();
  getResolvedChannel.mockClear();
});

describe('GET one-click eligibility', () => {
  it('answers basic eligibility without parsing a purchase or resolving language', async () => {
    const eligibility = vi.fn(async () => ({ enabled: true, reason: null }));
    const handle = await eligibilityHandler({ eligibility } as unknown as OneClickService);
    const req = request({});

    expect(await handle(req)).toEqual({ data: { enabled: true, reason: null } });
    expect(eligibility).toHaveBeenCalledWith(
      { customerAccountId: 'customer-1', organizationId: 'org-1', organizationRoleId: 'role-1' },
      CHANNEL_ID,
      undefined,
      {},
    );
    expect(req.responseLanguage).not.toHaveBeenCalled();
    expect(getResolvedChannel).not.toHaveBeenCalled();
  });

  it('passes the complete purchase and language context for a quantity total preview', async () => {
    const eligibility = vi.fn(async () => ({ enabled: true, reason: null, total: { total: 42 } }));
    const handle = await eligibilityHandler({ eligibility } as unknown as OneClickService);
    const req = request({
      productId: PRODUCT_ID,
      variantId: VARIANT_ID,
      quantity: '3',
      packagingUnitId: UNIT_ID,
    });

    expect(await handle(req)).toEqual({ data: { enabled: true, reason: null, total: { total: 42 } } });
    expect(eligibility).toHaveBeenCalledWith(
      { customerAccountId: 'customer-1', organizationId: 'org-1', organizationRoleId: 'role-1' },
      CHANNEL_ID,
      { productId: PRODUCT_ID, variantId: VARIANT_ID, quantity: 3, packagingUnitId: UNIT_ID },
      { language: 'pl', languageTag: 'pl' },
    );
    expect(req.responseLanguage).toHaveBeenCalledOnce();
    expect(getResolvedChannel).toHaveBeenCalledOnce();
  });
});
