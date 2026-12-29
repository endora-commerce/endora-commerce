import { describe, expect, it } from 'vitest';
import { CONSENT_LINK_RATE_LIMIT, CONSENT_WITHDRAW_RATE_LIMIT } from './routes.communication-consents.js';

describe('the limits of the withdrawal link’s routes', () => {
  it('lets the withdrawal take a mail provider’s one-click POSTs, as the newsletter’s unsubscribe does (issue #3029)', () => {
    expect(CONSENT_WITHDRAW_RATE_LIMIT).toMatchObject({ max: 6000, timeWindow: '1 minute' });
  });

  it('keeps the check at its own figure, in a bucket of its own', () => {
    expect(CONSENT_LINK_RATE_LIMIT).toMatchObject({ max: 60, timeWindow: '10 minutes' });
    const request = { ip: '198.51.100.7' } as never;
    expect(CONSENT_WITHDRAW_RATE_LIMIT.keyGenerator(request)).not.toBe(CONSENT_LINK_RATE_LIMIT.keyGenerator(request));
  });
});
