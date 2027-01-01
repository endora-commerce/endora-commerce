import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CartAuditService } from './cart-audit-service.js';

/**
 * `specs/202-product-visibility-rules/` FR-090 — submit-for-approval judges a line an accepted quote
 * keeps as the cart view does: the product of a line bound to the basket's **own** source quote,
 * which only the channel's website rule leaves out, reaches the minimums check as available. A line
 * naming another quote, or a basket with no source quote, keeps today's answer (unavailable).
 *
 * `assertCartMeetsMinimums` is replaced so the test reads what its `availableOnly` answers for the
 * basket's records; the HTTP path is `backend/test/integration/carts/quote-conversion-rule-excluded.test.ts`.
 */
const seen: { available: Array<{ id: string }> | null } = { available: null };
const STOP = new Error('stop after the availability answer');

vi.mock('./cart-minimums.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./cart-minimums.js')>();
  return {
    ...original,
    assertCartMeetsMinimums: vi.fn(
      async (_catalog: unknown, input: { availableOnly: (records: Array<{ id: string }>) => Promise<Array<{ id: string }>> }) => {
        seen.available = await input.availableOnly(RECORDS);
        throw STOP;
      },
    ),
  };
});

const { CartApprovalService } = await import('./cart-approval-service.js');

const CHANNEL = '00000000-0000-4000-8000-0000000000c9';
const ORG = '00000000-0000-4000-8000-0000000000b1';
const RECORDS = [
  { id: 'member', minOrderQuantity: null, returnable: true },
  { id: 'ruleExcluded', minOrderQuantity: null, returnable: true },
];

function harness(sourceQuoteRequestId: string | null, lineQuoteRequestId: string | null) {
  const cart = { id: 'cart-1', organizationId: ORG, salesChannelId: CHANNEL, approvalStatus: 'not_required', sourceQuoteRequestId };
  const items = [
    { id: 'line-1', productId: 'member', quantity: 1, quoteRequestId: lineQuoteRequestId },
    { id: 'line-2', productId: 'ruleExcluded', quantity: 1, quoteRequestId: lineQuoteRequestId },
  ];
  const em = { findOne: vi.fn(async () => cart), find: vi.fn(async () => items) };
  // Today's answer keeps `member`; with the flag, catalog also answers `ruleExcluded`.
  const filterAvailable = vi.fn(async (ids: readonly string[], scope: { admitRuleExcluded?: true }) =>
    new Set(ids.filter((id) => id === 'member' || (scope.admitRuleExcluded === true && id === 'ruleExcluded'))),
  );
  const availability = { filterAvailable, effectiveOrderRules: vi.fn(async () => new Map()), effectiveTexts: vi.fn() };
  const service = new CartApprovalService(
    (() => em) as unknown as () => EntityManager,
    {} as CartAuditService,
    { can: vi.fn(async () => false), rolesHolding: vi.fn() } as never,
    {} as never,
    { findByIds: async () => [], listVariantsByProductIds: async () => [] } as never,
    {} as never,
    availability as never,
    // The Command Bus: these cases are refused before the submission's Command.
    {} as never,
    vi.fn(),
  );
  return { service, cart, filterAvailable };
}

async function submit(h: ReturnType<typeof harness>): Promise<void> {
  await expect(
    h.service.submitForApproval(h.cart as never, { customerAccountId: 'buyer-1', organizationId: ORG }),
  ).rejects.toBe(STOP);
}

describe('submit-for-approval keeps a line of the basket’s source quote (spec 202, FR-090)', () => {
  beforeEach(() => {
    seen.available = null;
  });

  it('a line bound to the source quote: its rule-excluded product reaches the minimums as available', async () => {
    const h = harness('q-1', 'q-1');
    await submit(h);
    expect(seen.available!.map((r) => r.id)).toEqual(['member', 'ruleExcluded']);
    expect(h.filterAvailable).toHaveBeenLastCalledWith(['ruleExcluded'], expect.objectContaining({ admitRuleExcluded: true }));
  });

  it('a line naming another quote than the source: unavailable as today, never asked with the flag', async () => {
    const h = harness('q-1', 'q-2');
    await submit(h);
    expect(seen.available!.map((r) => r.id)).toEqual(['member']);
    for (const call of h.filterAvailable.mock.calls) expect(call[1]).not.toHaveProperty('admitRuleExcluded');
  });

  it('a basket with no source quote: unavailable as today, never asked with the flag', async () => {
    const h = harness(null, 'q-1');
    await submit(h);
    expect(seen.available!.map((r) => r.id)).toEqual(['member']);
    for (const call of h.filterAvailable.mock.calls) expect(call[1]).not.toHaveProperty('admitRuleExcluded');
  });
});
