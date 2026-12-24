import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { communicationConsentPurposeCodeSchema } from '@endora-commerce/contracts';
import { manifest } from '../../manifest.js';
import { createReviewRequestPurpose } from './review-request-purpose.js';

const bundleOf = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

/** `specs/215-product-reviews/` T095 — the purpose the module declares to the consent register (FR-063). */
describe('the review-request consent purpose', () => {
  it('is this module’s, under its own prefix, with its label in the bundle', () => {
    const purpose = createReviewRequestPurpose(async () => '');
    expect(purpose).toMatchObject({
      code: 'product_reviews.review_requests',
      contributorModuleId: manifest.id,
      labelMessage: { scope: 'product_reviews', key: 'consentPurpose.reviewRequests.label' },
    });
    expect(communicationConsentPurposeCodeSchema.safeParse(purpose.code).success).toBe(true);
    for (const bundle of [bundleOf('en'), bundleOf('pl')]) {
      expect(bundle['consentPurpose.reviewRequests.label']).toBeTruthy();
      expect(bundle['requestConsent.text']!.length).toBeLessThanOrEqual(2000);
    }
  });

  it.each([
    ['pl-PL', 'pl'],
    ['en-US', 'en'],
    ['x-private', 'en'],
  ])('its text for %s is the bundle’s, with the deployment’s wording, in %s', async (tag, language) => {
    const translate = vi.fn(async () => 'the wording');
    expect(await createReviewRequestPurpose(translate).resolveText({ language: tag, salesChannelId: 'channel-1', senderName: 'Acme Ltd.', shopName: 'Shop' })).toBe('the wording');
    expect(translate).toHaveBeenCalledWith('product_reviews', 'requestConsent.text', language);
  });

  it.each(['en', 'pl'])('its default text in %s names the sender and the shop, whatever their names hold', async (language) => {
    const template = bundleOf(language)['requestConsent.text']!;
    const text = await createReviewRequestPurpose(async () => template).resolveText({
      language,
      salesChannelId: 'channel-1',
      senderName: 'A {shop} $& Ltd.',
      shopName: 'Shop A',
    });
    expect(text).toBe(template.split('{company}').join('A {shop} $& Ltd.').replace('(the shop {shop})', '(the shop Shop A)').replace('(sklep {shop})', '(sklep Shop A)'));
    expect(text).toContain('A {shop} $& Ltd.');
    expect(text).toContain('Shop A');
  });
});
