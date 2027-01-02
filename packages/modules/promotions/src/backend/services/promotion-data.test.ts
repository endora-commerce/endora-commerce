import { describe, expect, it } from 'vitest';
import { buildPromotionData } from './promotion-data.js';
import { promotionStatusAt } from './promotion-status.js';

/** Issue #3990 — a stored minimum could be set through the API and never removed. */
describe('buildPromotionData', () => {
  const cleared = [
    'minCartSubtotal', 'validFrom', 'validUntil', 'organizationId', 'customerGroupId', 'productId', 'categoryId',
  ] as const;
  it.each(cleared)('a null %s clears the stored one, and one left out is not written', (field) => {
    expect(buildPromotionData({ name: 'P', [field]: null })).toMatchObject({ [field]: null });
    expect(buildPromotionData({ name: 'P' })).not.toHaveProperty(field);
  });

  it('writes a minimum, zero included', () => {
    expect(buildPromotionData({ name: 'P', minCartSubtotal: 0 })).toMatchObject({ minCartSubtotal: '0' });
  });
});

describe('promotionStatusAt', () => {
  const now = new Date('2026-07-01T12:00:00.000Z');
  const [before, after] = [new Date(now.getTime() - 1), new Date(now.getTime() + 1)];
  it.each([
    ['active', { isActive: true }],
    ['active', { isActive: true, validFrom: now, validUntil: now }],
    ['scheduled', { isActive: true, validFrom: after }],
    ['ended', { isActive: true, validUntil: before }],
    ['ended', { isActive: true, validFrom: after, validUntil: before }],
    ['off', { isActive: false, validUntil: before }],
    ['off', { isActive: false, validFrom: after }],
  ])('%s: %o', (status, promotion) => {
    expect(promotionStatusAt(promotion, now, false)).toBe(status);
    expect(promotionStatusAt(promotion, now, true)).toBe(status === 'active' ? 'used_up' : status);
  });
});
