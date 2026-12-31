import { describe, expect, it } from 'vitest';
import {
  COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH,
  COMMUNICATION_CONSENT_SOURCES,
  COMMUNICATION_CONSENT_WITHDRAWAL_SOURCES,
  ERROR_CODES,
  NEWSLETTER_CONSENT_SOURCES,
  adminCustomerCommunicationConsentsResponseSchema,
  communicationConsentProofKeepingSchema,
  communicationConsentProofEndingSchema,
  communicationConsentProofKindSchema,
  communicationConsentProofSchema,
  communicationConsentProofSourceSchema,
  communicationConsentPurposeCodeSchema,
  communicationConsentTextHashSchema,
  communicationConsentWithdrawBodySchema,
  myCommunicationConsentsResponseSchema,
  myCommunicationConsentsSchema,
} from './index.js';

/** `specs/215-product-reviews/contracts/communication-consents.md` §§1–3 (T110). */

const CONSENT = {
  id: '00000000-0000-4000-8000-0000000c0c01',
  shopName: 'Shop A',
  purposeCode: 'product_reviews.review_requests',
  label: 'Review requests',
  grantedAt: '2026-12-23T10:00:00.000Z',
  source: 'account',
  text: 'Send me an e-mail asking for a review.',
};

describe('a purpose code', () => {
  it('is `<moduleId>.<snake_case>`', () => {
    for (const code of ['product_reviews.review_requests', 'crm.follow_up', 'a1.b2']) {
      expect(communicationConsentPurposeCodeSchema.safeParse(code).success, code).toBe(true);
    }
    for (const code of [
      '',
      'review_requests',
      'product_reviews.',
      '.review_requests',
      'product_reviews.reviewRequests',
      'product_reviews.review-requests',
      'product_reviews.review.requests',
      'Product_reviews.review_requests',
      'product_reviews. review_requests',
      `product_reviews.${'a'.repeat(96)}`,
    ]) {
      expect(communicationConsentPurposeCodeSchema.safeParse(code).success, code).toBe(false);
    }
  });
});

describe('the closed sets', () => {
  it('name where a consent was given and how it was withdrawn', () => {
    expect(COMMUNICATION_CONSENT_SOURCES).toEqual(['checkout', 'account']);
    expect(COMMUNICATION_CONSENT_WITHDRAWAL_SOURCES).toEqual(['email_link', 'account', 'sender_changed']);
  });
});

describe('a text hash', () => {
  it('is 64 lowercase hexadecimal characters', () => {
    expect(communicationConsentTextHashSchema.safeParse('0f'.repeat(32)).success).toBe(true);
    for (const hash of ['', '0f'.repeat(31), '0F'.repeat(32), `${'0f'.repeat(32)}\n`, 'zz'.repeat(32)]) {
      expect(communicationConsentTextHashSchema.safeParse(hash).success, JSON.stringify(hash)).toBe(false);
    }
  });
});

describe('the body of a withdrawal link', () => {
  it('is one base64url token of bounded length and nothing else', () => {
    expect(communicationConsentWithdrawBodySchema.safeParse({ token: 'AbC-_9' }).success).toBe(true);
    for (const body of [
      undefined,
      null,
      {},
      { token: '' },
      { token: 'a b' },
      { token: 'a+b/c=' },
      { token: 42 },
      { token: 'a'.repeat(COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH + 1) },
      { token: 'AbC', purposeCode: 'product_reviews.review_requests' },
    ]) {
      expect(communicationConsentWithdrawBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});

describe("the customer's own list", () => {
  it('carries the label, or null while the purpose is not available, and whether anything is offered', () => {
    const parsed = myCommunicationConsentsSchema.parse({
      consents: [CONSENT, { ...CONSENT, purposeCode: 'crm.follow_up', label: null }],
      offered: false,
    });
    expect(parsed.consents.map((consent) => consent.label)).toEqual(['Review requests', null]);
    expect(myCommunicationConsentsResponseSchema.safeParse({ data: { consents: [], offered: true } }).success).toBe(true);
  });

  it('refuses a key it does not name, such as an account id or a withdrawal token', () => {
    for (const extra of [{ customerAccountId: 'x' }, { token: 'x' }, { textHash: 'x' }]) {
      expect(myCommunicationConsentsSchema.safeParse({ consents: [{ ...CONSENT, ...extra }], offered: true }).success).toBe(
        false,
      );
    }
    expect(myCommunicationConsentsSchema.safeParse({ consents: [], offered: true, email: 'x' }).success).toBe(false);
    expect(myCommunicationConsentsSchema.safeParse({ consents: [] }).success).toBe(false);
  });

  it('may say how the proof of the consents is kept after a deletion, and an older backend says nothing (issue #3755)', () => {
    const keeping = { years: 6, addressKept: true };
    expect(myCommunicationConsentsSchema.parse({ consents: [], offered: true, proofKeeping: keeping }).proofKeeping).toEqual(keeping);
    expect(myCommunicationConsentsSchema.parse({ consents: [], offered: true }).proofKeeping).toBeUndefined();
    expect(communicationConsentProofKeepingSchema.safeParse({ years: 1, addressKept: false }).success).toBe(true);
    for (const wrong of [{ years: 0, addressKept: true }, { years: 2.5, addressKept: true }, { years: 6 }, { ...keeping, address: 'x' }]) {
      expect(communicationConsentProofKeepingSchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe("an administrator's list of a customer's consents", () => {
  it('may say how their proof is kept after a deletion (issue #3755)', () => {
    const keeping = { years: 6, addressKept: false };
    expect(adminCustomerCommunicationConsentsResponseSchema.parse({ data: [], proofKeeping: keeping }).proofKeeping).toEqual(keeping);
    expect(adminCustomerCommunicationConsentsResponseSchema.safeParse({ data: [] }).success).toBe(true);
  });
});

describe('the error codes', () => {
  it.each([
    'COMMUNICATION_CONSENT_TEXT_CHANGED',
    'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE',
    'COMMUNICATION_CONSENT_LINK_INVALID',
    'COMMUNICATION_CONSENT_ON_BEHALF_REFUSED',
    'COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE',
    'COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE',
    'COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED',
    'COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY',
  ])('declares %s', (code) => {
    expect((ERROR_CODES as Record<string, string>)[code]).toBe(code);
  });
});

describe('how an archived consent ended (issue #3020)', () => {
  it('has every way a consent is withdrawn, the anonymisation of its account, and how a newsletter consent ends (issue #3755)', () => {
    expect(communicationConsentProofEndingSchema.options).toEqual([
      ...COMMUNICATION_CONSENT_WITHDRAWAL_SOURCES,
      'anonymized',
      'unsubscribed',
      'subscriber_deleted',
    ]);
  });
});

/** Issue #3755 — the archive holds the consents of an account and those of a newsletter subscriber. */
describe('a proof of either kind', () => {
  const ACCOUNT_PROOF = {
    id: '00000000-0000-4000-8000-0000000c0c02',
    kind: 'account',
    purposeCode: 'product_reviews.review_requests',
    consentType: null,
    label: 'Review requests',
    shopName: 'Shop A',
    grantedAt: '2026-12-23T10:00:00.000Z',
    confirmedAt: null,
    source: 'checkout',
    salesChannelId: '00000000-0000-4000-8000-0000000c0c03',
    language: 'en-US',
    text: 'Send me an e-mail asking for a review.',
    textRich: null,
    notice: 'Withdraw at any time.',
    senderName: 'Shop A Ltd',
    privacyPolicyUrl: 'https://shop.example/privacy',
    lastEmailAt: null,
    endedAt: '2026-12-24T10:00:00.000Z',
    ending: 'anonymized',
    provenanceKind: null,
    provenanceId: null,
    archivedAt: '2026-12-24T10:00:00.000Z',
    deleteAfter: '2033-01-01T12:00:00.000Z',
    addressKept: true,
  };
  const NEWSLETTER_PROOF = {
    ...ACCOUNT_PROOF,
    kind: 'newsletter',
    purposeCode: 'marketing_email',
    consentType: 'marketing',
    label: null,
    shopName: null,
    confirmedAt: '2026-12-23T10:05:00.000Z',
    source: 'cms-block',
    salesChannelId: null,
    text: 'Send me the newsletter.',
    textRich: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Send me the newsletter.' }] }] },
    notice: null,
    senderName: null,
    privacyPolicyUrl: null,
    ending: 'subscriber_deleted',
  };

  it('names its kind', () => {
    expect(communicationConsentProofKindSchema.options).toEqual(['account', 'newsletter']);
    expect(communicationConsentProofSchema.safeParse(ACCOUNT_PROOF).success).toBe(true);
    expect(communicationConsentProofSchema.safeParse({ ...ACCOUNT_PROOF, kind: 'other' }).success).toBe(false);
    const { kind: _kind, ...withoutKind } = ACCOUNT_PROOF;
    expect(communicationConsentProofSchema.safeParse(withoutKind).success).toBe(false);
  });

  it('holds a newsletter consent: its type, its rich wording and its confirmation, without a sender, notice or policy link', () => {
    expect(communicationConsentProofSchema.safeParse(NEWSLETTER_PROOF).success).toBe(true);
  });

  it('is shown where it was given, for either kind', () => {
    expect(communicationConsentProofSourceSchema.options).toEqual([
      ...new Set([...COMMUNICATION_CONSENT_SOURCES, ...NEWSLETTER_CONSENT_SOURCES]),
    ]);
  });

  it('never holds the address', () => {
    expect(communicationConsentProofSchema.safeParse({ ...ACCOUNT_PROOF, address: 'a@example.test' }).success).toBe(false);
  });
});
