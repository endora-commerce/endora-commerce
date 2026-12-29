import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #3742 (part 2) — the many-line price explanation call that the quote detail page uses
 * since #943/#3716, opened to the *New quote* page: `resolveCustomerPriceChunk` asks about one
 * chunk for a buyer that may name its Organization too, matches every answer to its line by
 * key, and lets a failure through for the caller to retry. `resolveCustomerPrices`, the detail
 * page's, still names the customer account alone and still answers a failed chunk as no price.
 */

const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: vi.fn(),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { resolveCustomerPriceChunk, resolveCustomerPrices } = await import(
  '../../../../packages/modules/quote_requests/src/admin/reference-view'
);

const RESOLVE = '/api/v1/admin/price-books/resolve';
const ACCOUNT = '00000000-0000-4000-8000-0000000c0001';
const ORGANIZATION = '00000000-0000-4000-8000-0000000000a1';
const CHANNEL = '00000000-0000-4000-8000-00000000c4a1';
const price = (amount: string) => ({ amount, currency: 'PLN', source: 'base' });

beforeEach(() => {
  postSpy.mockReset();
});

describe('resolveCustomerPriceChunk (issue #3742)', () => {
  it('names the Organization, the customer account and the channel, and asks about every line by its key', async () => {
    postSpy.mockResolvedValue({ data: [] });
    await resolveCustomerPriceChunk(
      { customerAccountId: ACCOUNT, organizationId: ORGANIZATION, salesChannelId: CHANNEL },
      [
        { key: 'line-1', productId: 'prod-1', quantity: 2 },
        { key: 'line-2', productId: 'prod-2', quantity: 5 },
      ],
    );
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy.mock.calls[0]![0]).toBe(RESOLVE);
    expect(postSpy.mock.calls[0]![1]).toEqual({
      salesChannelId: CHANNEL,
      buyer: { organizationId: ORGANIZATION, customerAccountId: ACCOUNT },
      lines: [
        { key: 'line-1', productId: 'prod-1', quantity: 2 },
        { key: 'line-2', productId: 'prod-2', quantity: 5 },
      ],
    });
  });

  it('matches answers by key, unrounded: a line left out has no price, a key not asked about lands nowhere', async () => {
    postSpy.mockResolvedValue({
      data: [
        { key: 'line-3', price: price('3.12345') },
        { key: 'stranger', price: price('99.00') },
        { key: 'line-1', price: price('10.5000') },
      ],
    });
    const answers = await resolveCustomerPriceChunk({ customerAccountId: ACCOUNT, organizationId: ORGANIZATION }, [
      { key: 'line-1', productId: 'prod-1', quantity: 1 },
      { key: 'line-2', productId: 'prod-2', quantity: 1 },
      { key: 'line-3', productId: 'prod-3', quantity: 1 },
    ]);
    expect(answers).toEqual(
      new Map([
        ['line-1', { amount: '10.5000', currency: 'PLN' }],
        ['line-2', null],
        ['line-3', { amount: '3.12345', currency: 'PLN' }],
      ]),
    );
  });

  it('lets a failure through, as it came, for the caller to retry', async () => {
    const refusal = new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'x', requestId: 'r' } } as never);
    postSpy.mockRejectedValue(refusal);
    await expect(
      resolveCustomerPriceChunk({ customerAccountId: ACCOUNT }, [{ key: 'line-1', productId: 'prod-1', quantity: 1 }]),
    ).rejects.toBe(refusal);
  });
});

describe('resolveCustomerPrices — the quote detail page, unchanged', () => {
  it('names the customer account alone, even when handed a request that carries its Organization', async () => {
    postSpy.mockResolvedValue({ data: [{ key: 'a', price: price('10.00') }] });
    const chunks: Array<ReadonlyMap<string, unknown>> = [];
    // The detail page hands over the request itself, which has an `organizationId`.
    const rfq = { customerAccountId: ACCOUNT, organizationId: ORGANIZATION, salesChannelId: CHANNEL };
    await resolveCustomerPrices(rfq, [{ key: 'a', productId: 'prod-1', quantity: 1 }], (answers) => chunks.push(answers));
    expect(postSpy.mock.calls[0]![1]).toEqual({
      salesChannelId: CHANNEL,
      buyer: { customerAccountId: ACCOUNT },
      lines: [{ key: 'a', productId: 'prod-1', quantity: 1 }],
    });
    expect(chunks).toEqual([new Map([['a', { amount: 10, currency: 'PLN' }]])]);
  });

  it('still answers a failed chunk as no price for its lines', async () => {
    postSpy.mockRejectedValue(new ApiError(503, { error: { code: 'INTERNAL', message: 'x', requestId: 'r' } } as never));
    const chunks: Array<ReadonlyMap<string, unknown>> = [];
    await resolveCustomerPrices({ customerAccountId: ACCOUNT }, [{ key: 'a', productId: 'prod-1', quantity: 1 }], (answers) =>
      chunks.push(answers),
    );
    expect(chunks).toEqual([new Map([['a', null]])]);
  });
});
