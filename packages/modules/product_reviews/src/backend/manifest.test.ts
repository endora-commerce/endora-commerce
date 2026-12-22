import { describe, expect, it } from 'vitest';
import { PRODUCT_REVIEWS_SETTING_CODES } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/** `specs/215-product-reviews/` T003 — what the module declares to the platform. */
describe('the product_reviews manifest', () => {
  it('is switchable and off on a fresh install (FR-001, FR-002)', () => {
    expect(manifest.id).toBe('product_reviews');
    expect(manifest.activation).toEqual({ settingCode: PRODUCT_REVIEWS_SETTING_CODES.ENABLED, default: false });
  });

  it('binds only owners no operator can switch off (research R-2)', () => {
    expect(manifest.dependencies).toEqual([
      'auth',
      'catalog',
      'customer_accounts',
      'orders',
      'organizations',
      'sales_channels',
      'settings',
      'transactional_emails',
    ]);
    expect(manifest.nonBindingDependencies ?? []).toEqual([]);
  });

  /**
   * The exact list, so a setting nobody looked at fails here: none may make a decision about a review
   * depend on its rating (FR-005, FR-094).
   */
  it('has exactly these settings, none of them about the rating', () => {
    const settings = manifest.settings!.settings;
    expect(settings.map((setting) => setting.code)).toEqual(['product_reviews.enabled']);
    expect(settings[0]).toMatchObject({ groupCode: 'product_reviews', valueType: 'boolean', defaultValue: false });
    expect(manifest.settings!.groups.map((group) => group.code)).toEqual(['product_reviews']);
  });

  it('declares no permission, palette action or error code before the surface that needs one', () => {
    expect(manifest.permissions ?? []).toEqual([]);
    expect(manifest.actions ?? []).toEqual([]);
    expect(manifest.errorCodes ?? []).toEqual([]);
  });

  it('lists its erasure', () => {
    expect(manifest.erasureActions).toEqual(['product_review.erase_personal_data']);
  });

  it('takes part in an Organization merge with every organisation reference it holds', () => {
    expect(manifest.merge?.participates).toEqual([
      {
        host: 'organization',
        key: 'product-reviews',
        phase: 'records',
        references: [
          { entity: 'ProductReview', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewReport', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ]);
  });

  it('ships its bundles and its pages from the package root', () => {
    expect(manifest.i18n).toEqual({ bundlesDir: 'i18n' });
    expect(manifest.docs).toEqual({ dir: 'docs' });
  });
});
