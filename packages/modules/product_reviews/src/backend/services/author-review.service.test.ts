import { describe, expect, it, vi } from 'vitest';
import { ProductReview } from '../entities/product-review.entity.js';
import { AuthorReviewService, defaultDisplayName } from './author-review.service.js';

/**
 * The name a review is shown under unless its author chooses another (FR-011). An account without a
 * name gets none: a stored word would be one language's, and the storefront shows *Anonymous
 * customer* in the reader's own.
 */
describe('defaultDisplayName', () => {
  it('is the first name and the initial of the last', () => {
    expect(defaultDisplayName('Ada', 'lovelace')).toBe('Ada L.');
    expect(defaultDisplayName('  Ada ', null)).toBe('Ada');
    expect(defaultDisplayName(null, 'Lovelace')).toBe('L.');
  });

  it('is no name at all for an account without one, in no language', () => {
    expect(defaultDisplayName(null, null)).toBeNull();
    expect(defaultDisplayName('', '  ')).toBeNull();
    expect(defaultDisplayName(undefined, undefined)).toBeNull();
  });

  it('is cut to the 60 characters a display name holds', () => {
    expect(defaultDisplayName('x'.repeat(80), 'Y')).toHaveLength(60);
  });
});

/**
 * An author's edit of a review that stays published emits no event (`review-submission.command.ts`),
 * and the storefront caches the published text: the service drops the product after the run.
 */
describe('AuthorReviewService revalidates what no event announces', () => {
  const ACCOUNT = 'a0000000-0000-4000-8000-000000000001';
  const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
  const CHANNEL = 'd0000000-0000-4000-8000-000000000001';

  function service(status: ProductReview['status']) {
    const review = Object.assign(new ProductReview(), { id: 'r', productId: PRODUCT, salesChannelId: CHANNEL, status, rating: 4, version: 2 });
    const order: string[] = [];
    const deps = {
      emFactory: () => ({}) as never,
      commandBus: {
        run: vi.fn(async () => {
          order.push('run');
          return review;
        }),
      },
      scope: {} as never,
      verification: {} as never,
      summaries: {} as never,
      customerAccounts: () => ({ findById: async () => ({ id: ACCOUNT, organizationId: 'o', firstName: 'Ada', lastName: 'L' }) as never }),
      availability: () => ({ filterAvailable: async () => new Set<string>(), effectiveTexts: async () => new Map() }) as never,
      urlKeys: () => ({ effectiveKeys: async () => new Map() }) as never,
      revalidation: {
        products: vi.fn(async (ids: readonly string[]) => {
          order.push(`revalidate ${ids.join(',')}`);
        }),
      },
    };
    const request = {
      actor: { customerAccountId: ACCOUNT, organizationId: 'o' },
      channel: { id: CHANNEL } as never,
      language: 'pl-PL',
      audience: { kind: 'anonymous' } as never,
      onBehalf: false,
    };
    return { service: new AuthorReviewService(deps as never), deps, order, request };
  }

  it('drops the product after an edit of a published review, once the run has returned', async () => {
    const h = service('approved');
    await h.service.update(h.request, 'r', { expectedVersion: 2, body: 'New words' });
    expect(h.order).toEqual(['run', `revalidate ${PRODUCT}`]);
  });

  it('drops nothing for an edit of a review nobody can see', async () => {
    for (const status of ['pending', 'rejected'] as const) {
      const h = service(status);
      await h.service.update(h.request, 'r', { expectedVersion: 2, body: 'New words' });
      expect(h.deps.revalidation.products).not.toHaveBeenCalled();
    }
  });

  it('a refused edit drops nothing', async () => {
    const h = service('approved');
    h.deps.commandBus.run.mockRejectedValueOnce(new Error('VERSION_CONFLICT'));
    await expect(h.service.update(h.request, 'r', { expectedVersion: 1, body: 'x' })).rejects.toThrow();
    expect(h.deps.revalidation.products).not.toHaveBeenCalled();
  });
});
