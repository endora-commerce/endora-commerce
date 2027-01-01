import { describe, expect, it, vi } from 'vitest';
import { CommunicationConsentPurposeRegistry } from './communication-consent-purpose-registry.js';

/** `specs/215-product-reviews/contracts/communication-consents.md` §1 (T112). */
const CODE = 'product_reviews.review_requests';

function purpose(overrides: Record<string, unknown> = {}) {
  return {
    code: CODE,
    contributorModuleId: 'product_reviews',
    resolveText: vi.fn(async ({ language }: { language: string }) => `Agree (${language})`),
    labelMessage: { scope: 'product_reviews', key: 'consentPurpose.reviewRequests.label' },
    ...overrides,
  };
}

describe('CommunicationConsentPurposeRegistry', () => {
  it('refuses a code without the contributor’s prefix, or of another shape', () => {
    const registry = new CommunicationConsentPurposeRegistry(() => true);
    for (const code of ['crm.review_requests', 'product_reviews_x.a', 'review_requests', 'product_reviews.reviewRequests']) {
      expect(() => registry.register(purpose({ code })), code).toThrow(/product_reviews/);
    }
  });

  it('refuses a second purpose under one code', () => {
    const registry = new CommunicationConsentPurposeRegistry(() => true);
    const first = purpose();
    registry.register(first);
    expect(() => registry.register(first)).not.toThrow();
    expect(() => registry.register(purpose())).toThrow(/already declared/);
  });

  it('answers a purpose only while its contributor is present, asked at every read', () => {
    let present = true;
    const registry = new CommunicationConsentPurposeRegistry((id) => id === 'product_reviews' && present);
    registry.register(purpose());
    expect(registry.available(CODE)?.code).toBe(CODE);
    expect(registry.offered()).toBe(true);
    present = false;
    expect(registry.available(CODE)).toBeNull();
    expect(registry.offered()).toBe(false);
    present = true;
    expect(registry.available(CODE)?.code).toBe(CODE);
  });

  it('answers a code nobody declares as one that is not available', () => {
    const registry = new CommunicationConsentPurposeRegistry(() => true);
    expect(registry.available('gone.purpose')).toBeNull();
    expect(registry.offered()).toBe(false);
  });
});
