import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  CHECKOUT_EXTENSIONS_MAX_BYTES,
  PAYER_BILLING_OVERRIDE_CONFLICT,
  checkoutExtensionsSchema,
  placeOrderRequestSchema,
  placeOrderRouteRequestSchema,
  type CheckoutExtensions,
  type PlaceOrderRequest,
} from './orders.js';

/**
 * Issue #2681 — what a storefront checkout section hands `order.place`: per module id, an object of
 * the section's local names to values, at most 16 KiB as JSON. The buyer placement body carries it
 * beside the unchanged placement request.
 */
const IDS = {
  deliveryAddressId: '00000000-0000-4000-8000-000000000001',
  billingAddressId: '00000000-0000-4000-8000-000000000002',
  deliveryMethodId: '00000000-0000-4000-8000-000000000003',
  paymentMethodId: '00000000-0000-4000-8000-000000000004',
};

describe('checkoutExtensionsSchema', () => {
  it('takes module ids, each with an object of local names', () => {
    const value = { acme_gifts: { giftNote: 'For Ada', wrap: true }, b2b_po: { reference: 'PO-1' } };
    expect(checkoutExtensionsSchema.parse(value)).toEqual(value);
  });

  it.each([
    ['a key that is not a module id', { 'Acme-Gifts': { giftNote: 'x' } }],
    ['a module id with a leading underscore', { _lifecycle: { x: 1 } }],
    ['a slice that is not an object', { acme_gifts: 'x' }],
    ['a slice that is an array', { acme_gifts: ['x'] }],
    ['a local name that is not camelCase', { acme_gifts: { 'gift-note': 'x' } }],
  ])('refuses %s', (_name, value) => {
    expect(checkoutExtensionsSchema.safeParse(value).success).toBe(false);
  });

  it('is capped at 16 KiB measured on the JSON text, in bytes', () => {
    expect(CHECKOUT_EXTENSIONS_MAX_BYTES).toBe(16 * 1024);
    const wrapper = JSON.stringify({ acme_gifts: { giftNote: '' } }).length;
    const fits = { acme_gifts: { giftNote: 'a'.repeat(CHECKOUT_EXTENSIONS_MAX_BYTES - wrapper) } };
    expect(checkoutExtensionsSchema.safeParse(fits).success).toBe(true);
    const over = { acme_gifts: { giftNote: 'a'.repeat(CHECKOUT_EXTENSIONS_MAX_BYTES - wrapper + 1) } };
    expect(checkoutExtensionsSchema.safeParse(over).success).toBe(false);
    // Two bytes a character: half the characters reach the cap.
    const wide = { acme_gifts: { giftNote: 'ł'.repeat(Math.ceil((CHECKOUT_EXTENSIONS_MAX_BYTES - wrapper + 1) / 2)) } };
    expect(checkoutExtensionsSchema.safeParse(wide).success).toBe(false);
  });

  it('does not repeat a value in its refusal', () => {
    const sentinel = `SENTINEL${'a'.repeat(CHECKOUT_EXTENSIONS_MAX_BYTES)}`;
    const result = checkoutExtensionsSchema.safeParse({ acme_gifts: { giftNote: sentinel } });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('SENTINEL');
  });
});

describe('placeOrderRouteRequestSchema', () => {
  it('is the placement request plus an optional `extensions`', () => {
    const extensions = { acme_gifts: { giftNote: 'For Ada' } };
    expect(placeOrderRouteRequestSchema.parse({ ...IDS, extensions })).toEqual({ ...IDS, extensions });
    expect(placeOrderRouteRequestSchema.parse(IDS)).toEqual(IDS);
    expect(placeOrderRouteRequestSchema.safeParse({ ...IDS, extensions: { 'Not-An-Id': {} } }).success).toBe(false);
  });

  it('keeps the placement request’s own refusals', () => {
    const result = placeOrderRouteRequestSchema.safeParse({
      ...IDS,
      payerOrganizationId: '00000000-0000-4000-8000-000000000005',
      billingTaxId: '123',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(PAYER_BILLING_OVERRIDE_CONFLICT);
  });

  it('leaves the placement request itself without `extensions`', () => {
    expect('extensions' in placeOrderRequestSchema.shape).toBe(false);
    expect(placeOrderRequestSchema.parse({ ...IDS, extensions: { acme_gifts: {} } })).toEqual(IDS);
    expectTypeOf<PlaceOrderRequest>().not.toHaveProperty('extensions');
    expectTypeOf<z.infer<typeof placeOrderRouteRequestSchema>['extensions']>().toEqualTypeOf<CheckoutExtensions | undefined>();
  });

  it('is described for the API document', () => {
    const json = z.toJSONSchema(placeOrderRouteRequestSchema, { io: 'input' }) as {
      properties: Record<string, { description?: string }>;
    };
    expect(json.properties['extensions']?.description).toMatch(/module id/);
  });
});
