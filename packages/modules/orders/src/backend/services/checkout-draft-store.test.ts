import { describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { CHECKOUT_DRAFT_TTL_SECONDS, checkoutDraftSchema, type CheckoutDraft } from '@endora-commerce/contracts';
import { CheckoutDraftStore, type CheckoutDraftOwner } from './checkout-draft-store.js';

/**
 * Issue #3642 — what the buyer chose at checkout, kept after a refused placement so "Try again"
 * reopens checkout as they left it. One draft per buyer session, scoped to the buyer's
 * Organization. These cases hold the key and the TTL rules against a Redis double;
 * `backend/test/contract/orders/checkout-draft.test.ts` holds the routes against a real one.
 */

interface Entry {
  value: string;
  ttl: number | null;
}

function fakeRedis(): { redis: Redis; entries: Map<string, Entry>; commands: string[] } {
  const entries = new Map<string, Entry>();
  const commands: string[] = [];
  const redis = {
    async get(key: string) {
      commands.push(`get ${key}`);
      return entries.get(key)?.value ?? null;
    },
    async set(key: string, value: string, mode?: string, seconds?: number) {
      commands.push(`set ${key}`);
      entries.set(key, { value, ttl: mode === 'EX' && typeof seconds === 'number' ? seconds : null });
      return 'OK';
    },
    async del(key: string) {
      commands.push(`del ${key}`);
      return entries.delete(key) ? 1 : 0;
    },
  } as unknown as Redis;
  return { redis, entries, commands };
}

const ORG_A = '00000000-0000-4000-8000-0000000000aa';
const ORG_B = '00000000-0000-4000-8000-0000000000ab';
const BUYER = '00000000-0000-4000-8000-0000000000a1';
const OTHER_BUYER = '00000000-0000-4000-8000-0000000000a2';

const owner = (overrides: Partial<CheckoutDraftOwner> = {}): CheckoutDraftOwner => ({
  organizationId: ORG_A,
  customerAccountId: BUYER,
  sessionToken: 'session-id.raw-secret-token',
  ...overrides,
});

const draft: CheckoutDraft = {
  cartId: '00000000-0000-4000-8000-00000000c001',
  customerNote: 'Ring twice, gate B.',
  deliveryMethodId: '00000000-0000-4000-8000-00000000d001',
  paymentMethodId: '00000000-0000-4000-8000-00000000e001',
  deliveryPoint: {
    methodId: '00000000-0000-4000-8000-00000000d001',
    provider: 'parcel_lockers',
    pointId: 'WAW01A',
    label: 'Locker WAW01A',
  },
  labels: { deliveryMethod: 'Parcel locker', paymentMethod: 'Bank transfer' },
};

describe('CheckoutDraftStore (issue #3642)', () => {
  it('reads back what it wrote for the same buyer session', async () => {
    const { redis } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    await store.put(owner(), draft);
    expect(await store.get(owner())).toEqual(draft);
  });

  it('answers null when there is no draft', async () => {
    const { redis } = fakeRedis();
    expect(await new CheckoutDraftStore(redis).get(owner())).toBeNull();
  });

  it('keys by organization, buyer and a digest of the session, never the raw session token', () => {
    const key = CheckoutDraftStore.keyFor(owner());
    expect(key.startsWith('b2b:orders:checkout_draft:')).toBe(true);
    expect(key).toContain(ORG_A);
    expect(key).toContain(BUYER);
    expect(key).not.toContain('raw-secret-token');
    expect(key).not.toContain('session-id');
  });

  it.each([
    ['another session of the same buyer', { sessionToken: 'session-id.another-token' }],
    ['another organization, same session', { organizationId: ORG_B }],
    ['another customer account, same session', { customerAccountId: OTHER_BUYER }],
  ])('%s reads null', async (_case, other) => {
    const { redis } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    await store.put(owner(), draft);
    expect(await store.get(owner(other))).toBeNull();
  });

  it('reads null when the stored value names another owner than its key', async () => {
    const { redis, entries } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    entries.set(CheckoutDraftStore.keyFor(owner()), {
      value: JSON.stringify({ organizationId: ORG_B, customerAccountId: BUYER, draft }),
      ttl: CHECKOUT_DRAFT_TTL_SECONDS,
    });
    expect(await store.get(owner())).toBeNull();
    entries.set(CheckoutDraftStore.keyFor(owner()), {
      value: JSON.stringify({ organizationId: ORG_A, customerAccountId: OTHER_BUYER, draft }),
      ttl: CHECKOUT_DRAFT_TTL_SECONDS,
    });
    expect(await store.get(owner())).toBeNull();
  });

  it('drops an unreadable value and reads null', async () => {
    const { redis, entries } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    const key = CheckoutDraftStore.keyFor(owner());
    entries.set(key, { value: '{not json', ttl: 10 });
    expect(await store.get(owner())).toBeNull();
    expect(entries.has(key)).toBe(false);
  });

  it('sets the TTL on write only: one hour, and a read neither extends nor consumes it', async () => {
    const { redis, entries, commands } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    await store.put(owner(), draft);
    const key = CheckoutDraftStore.keyFor(owner());
    expect(CHECKOUT_DRAFT_TTL_SECONDS).toBe(60 * 60);
    expect(entries.get(key)?.ttl).toBe(CHECKOUT_DRAFT_TTL_SECONDS);

    commands.length = 0;
    expect(await store.get(owner())).toEqual(draft);
    expect(await store.get(owner())).toEqual(draft);
    expect(commands).toEqual([`get ${key}`, `get ${key}`]);
  });

  it('delete drops the draft of that session only', async () => {
    const { redis } = fakeRedis();
    const store = new CheckoutDraftStore(redis);
    const elsewhere = owner({ sessionToken: 'session-id.another-token' });
    await store.put(owner(), draft);
    await store.put(elsewhere, draft);
    await store.delete(owner());
    expect(await store.get(owner())).toBeNull();
    expect(await store.get(elsewhere)).toEqual(draft);
  });
});

describe('checkoutDraftSchema (issue #3642)', () => {
  it('caps the note at 4000 characters, like the placement', () => {
    expect(checkoutDraftSchema.safeParse({ ...draft, customerNote: 'x'.repeat(4000) }).success).toBe(true);
    expect(checkoutDraftSchema.safeParse({ ...draft, customerNote: 'x'.repeat(4001) }).success).toBe(false);
  });

  it('keeps addresses, invoice data, the payer and adapter data (review of PR #3669)', () => {
    const full = {
      ...draft,
      deliveryAddressId: '00000000-0000-4000-8000-00000000a001',
      billingAddressId: '00000000-0000-4000-8000-00000000a002',
      billingSameAsShipping: false,
      companyInvoice: true,
      billingCompanyName: 'Kept Company sp. z o.o.',
      billingTaxId: 'PL7740001454',
      payerOrganizationId: '00000000-0000-4000-8000-00000000f001',
      payerBillingAddressId: '00000000-0000-4000-8000-00000000f002',
      shippingAdapterData: { methodId: '00000000-0000-4000-8000-00000000d001', values: { targetPoint: 'WAW01A' } },
      labels: { ...draft.labels, payer: 'Acme Payer' },
    };
    expect(checkoutDraftSchema.parse(full)).toEqual(full);
    expect(checkoutDraftSchema.safeParse({ ...full, billingCompanyName: 'x'.repeat(256) }).success).toBe(false);
    expect(checkoutDraftSchema.safeParse({ ...full, billingTaxId: 'x'.repeat(33) }).success).toBe(false);
  });

  it('needs the cart, and nothing else but the labels object', () => {
    expect(checkoutDraftSchema.safeParse({ cartId: draft.cartId, labels: {} }).success).toBe(true);
    expect(checkoutDraftSchema.safeParse({ labels: {} }).success).toBe(false);
  });
});
