import { describe, expect, it, vi } from 'vitest';

vi.mock('./order-line-order.js', () => ({
  loadArrangedOrderLines: async () => ({ lines: [{ productId: 'prod-1', variantId: null, quantity: 2 }] }),
}));

const { OrderCloneToQuoteService } = await import('./order-clone-to-quote-service.js');

/**
 * Feature 163 (FR-018; code review of the T155 fix round) — a buyer's clone of an
 * order into a quote request is judged where the buyer is: the request's channel
 * and the scope language its tag resolves to, beside the message language, as
 * every buyer seam (`CreateForCustomerOptions`). The operator's clone keeps
 * `minimums: 'warn'` and names no tag — an operator speaks the channel default.
 */

const B2C = '00000000-0000-4000-8000-0000000000d1';
const CTX = { customerAccountId: 'cust-1', organizationId: 'org-1' };

const OPERATOR_ID = '00000000-0000-4000-8000-0000000000a9';

function rig(productVisibility?: { assertLinesInCategory: (...args: unknown[]) => Promise<void> }) {
  const createForCustomer = vi.fn(async (_ctx: unknown, _request: unknown, _options: unknown) => ({ id: 'rfq-1' }));
  const service = new OrderCloneToQuoteService(
    () => ({ findOne: async () => ({ id: '00000000-0000-4000-8000-781000000012' }) }) as never,
    () => ({ createForCustomer }) as never,
    // `specs/170-organization-roles/` WP-07 — the read scope asks the
    // permission port; a member without `orders.view_organization` is pinned to
    // the orders they placed, which is all this file needs.
    { can: async () => false } as never,
    // Issue #3558 — `prod-1` is not sold in variants.
    { findByIds: async () => [{ id: 'prod-1', type: 'simple' }], listVariantsByProductIds: async () => [] } as never,
    productVisibility as never,
  );
  return { service, createForCustomer };
}

const ADMIN = { kind: 'admin', adminUserId: OPERATOR_ID } as const;
const BUYER = { kind: 'buyer' } as const;

describe('163 — order clone to a quote request', () => {
  it('threads the buyer’s message language, language tag and channel', async () => {
    const { service, createForCustomer } = rig();
    await service.clone('00000000-0000-4000-8000-781000000012', CTX, { lineCheck: BUYER, language: 'pl', languageTag: 'de-DE', salesChannelId: B2C });
    expect(createForCustomer.mock.calls[0]?.[2]).toEqual({ language: 'pl', languageTag: 'de-DE', salesChannelId: B2C });
  });

  // Spec 202 T093c (FR-091) — and admits a product the website rule alone leaves out, explicitly.
  it('keeps the operator’s clone at minimums warn, with no tag', async () => {
    const assertLinesInCategory = vi.fn(async () => {});
    const { service, createForCustomer } = rig({ assertLinesInCategory });
    await service.clone('00000000-0000-4000-8000-781000000012', CTX, { actor: 'operator', lineCheck: ADMIN });
    expect(createForCustomer.mock.calls[0]?.[2]).toEqual({ minimums: 'warn', admitRuleExcluded: true, variantsLater: true });
    expect(assertLinesInCategory).toHaveBeenCalledWith(ADMIN, [{ productId: 'prod-1', variantId: null, path: 'items.0' }]);
  });
});

describe('spec 202 (review 3a) — who the clone’s lines are checked for is always said', () => {
  it('the buyer’s clone asks nothing', async () => {
    const assertLinesInCategory = vi.fn(async () => {});
    const { service } = rig({ assertLinesInCategory });
    await service.clone('00000000-0000-4000-8000-781000000012', CTX, { lineCheck: BUYER });
    expect(assertLinesInCategory).not.toHaveBeenCalled();
  });

  it('an administrator’s line check runs whatever the minimums actor, and a refusal creates nothing', async () => {
    const refusal = new Error('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
    const assertLinesInCategory = vi.fn(async () => {
      throw refusal;
    });
    const { service, createForCustomer } = rig({ assertLinesInCategory });
    await expect(service.clone('00000000-0000-4000-8000-781000000012', CTX, { lineCheck: ADMIN })).rejects.toBe(refusal);
    expect(createForCustomer).not.toHaveBeenCalled();
  });

  it('the operator’s minimums with the buyer’s line check is refused, never cloned unchecked', async () => {
    const assertLinesInCategory = vi.fn(async () => {});
    const { service, createForCustomer } = rig({ assertLinesInCategory });
    await expect(service.clone('00000000-0000-4000-8000-781000000012', CTX, { actor: 'operator', lineCheck: BUYER })).rejects.toThrow(
      /administrator/,
    );
    expect(createForCustomer).not.toHaveBeenCalled();
  });

  it('the choice is mandatory: a clone that names no line check does not compile', () => {
    const { service } = rig();
    // @ts-expect-error — `lineCheck` is required.
    void (() => service.clone('00000000-0000-4000-8000-781000000012', CTX, { actor: 'operator' }));
    // @ts-expect-error — and so are the options.
    void (() => service.clone('00000000-0000-4000-8000-781000000012', CTX));
  });
});
