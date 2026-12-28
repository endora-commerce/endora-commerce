import { describe, expect, it } from 'vitest';
import { apiBaseUrl } from '@endora-commerce/admin-kit/lib';
import { newsletterClient } from '../../../../packages/modules/newsletter/src/admin/api/newsletter-client';

/** The CSV export is a link the browser follows, so it has to lead to the API and not to the admin. */
describe('newsletterClient.subscribersExportUrl', () => {
  it('names the address of the API, with the filters of the list', () => {
    expect(new URL(apiBaseUrl).origin).toMatch(/^https?:/);
    expect(newsletterClient.subscribersExportUrl({ q: 'a+b@example.com', missingConsent: 'newsletter_marketing' })).toBe(
      `${apiBaseUrl}/api/v1/admin/newsletter/subscribers/export?q=a%2Bb%40example.com&missingConsent=newsletter_marketing`,
    );
  });
});
