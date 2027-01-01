import { describe, expect, it } from 'vitest';
import {
  IMPERSONATION_HANDOFF_EXCHANGE_PATH,
  IMPERSONATION_HANDOFF_TTL_SECONDS,
  IMPERSONATION_STOREFRONT_COMPLETE_PATH,
  IMPERSONATION_STOREFRONT_END_PATH,
  impersonationEndResponseSchema,
  impersonationHandoffExchangeRequestSchema,
  impersonationHandoffExchangeResponseSchema,
  impersonationStartResponseSchema,
} from './admin.js';
import { ERROR_CODES } from './errors.js';
import { isStorefrontDocumentPath } from './storefront-locale-path.js';

/**
 * Issue #3912 — a support session handed to the storefront's own host: the
 * start answers a single-use link, the storefront redeems it server-to-server
 * and ends the session with its own cookie.
 */
const CODE = 'A'.repeat(43);

describe('impersonation hand-off contracts (#3912)', () => {
  it('names the routes and a short lifetime', () => {
    expect(IMPERSONATION_STOREFRONT_COMPLETE_PATH).toBe('/auth/impersonation/complete');
    expect(IMPERSONATION_STOREFRONT_END_PATH).toBe('/auth/impersonation/end');
    expect(IMPERSONATION_HANDOFF_EXCHANGE_PATH).toBe('/api/v1/auth/impersonation/exchange');
    expect(IMPERSONATION_HANDOFF_TTL_SECONDS).toBeLessThanOrEqual(300);
    expect(ERROR_CODES.IMPERSONATION_HANDOFF_INVALID).toBe('IMPERSONATION_HANDOFF_INVALID');
  });

  it('the start answers the hand-off link', () => {
    const base = {
      impersonationSessionId: '00000000-0000-4000-8000-000000391201',
      impersonatedCustomerAccount: {
        id: '00000000-0000-4000-8000-000000391202',
        email: 'buyer@example.test',
        firstName: 'B',
        lastName: 'U',
        organizationRole: { id: '00000000-0000-4000-8000-000000391203', kind: 'custom', name: 'Buyer' },
      },
    };
    const storefrontHandoff = { url: `https://shop.example.test/auth/impersonation/complete?code=${CODE}`, expiresAt: '2027-01-01T12:02:00.000Z' };
    expect(impersonationStartResponseSchema.safeParse({ ...base, storefrontHandoff }).success).toBe(true);
    expect(impersonationStartResponseSchema.safeParse(base).success).toBe(false);
  });

  it('the exchange takes exactly the code', () => {
    expect(impersonationHandoffExchangeRequestSchema.safeParse({ code: CODE }).success).toBe(true);
    expect(impersonationHandoffExchangeRequestSchema.safeParse({ code: CODE.slice(1) }).success).toBe(false);
    expect(impersonationHandoffExchangeRequestSchema.safeParse({ code: `${CODE.slice(1)}!` }).success).toBe(false);
    expect(impersonationHandoffExchangeRequestSchema.safeParse({ code: CODE, salesChannelId: 'x' }).success).toBe(false);
    expect(impersonationHandoffExchangeResponseSchema.safeParse({ data: { redirectPath: '/account' } }).success).toBe(true);
  });

  it('the end says whether the administrator session was handed back', () => {
    expect(impersonationEndResponseSchema.safeParse({ data: { restored: false } }).success).toBe(true);
    expect(impersonationEndResponseSchema.safeParse({ data: { restored: true } }).success).toBe(true);
  });

  it.each(['/auth/impersonation/complete', '/auth/impersonation/end'])('%s is a route handler, not a document', (path) => {
    expect(isStorefrontDocumentPath(path)).toBe(false);
  });
});
