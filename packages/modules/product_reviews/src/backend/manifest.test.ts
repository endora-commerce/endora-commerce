import { describe, expect, it } from 'vitest';
import { PRODUCT_REVIEWS_SETTING_CODES } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/** `specs/215-product-reviews/` T003 — what the module declares to the platform. */
describe('the product_reviews manifest', () => {
  it('is switchable and off on a fresh install (FR-001, FR-002)', () => {
    expect(manifest.id).toBe('product_reviews');
    expect(manifest.activation).toEqual({
      settingCode: PRODUCT_REVIEWS_SETTING_CODES.ENABLED,
      default: false,
      keepsPersonalDataWhileOff: true,
    });
  });

  it('binds only owners no operator can switch off (research R-2)', () => {
    expect(manifest.dependencies).toEqual([
      'admin_roles',
      'auth',
      'catalog',
      'customer_accounts',
      'orders',
      'organizations',
      'sales_channels',
      'settings',
      'transactional_emails',
    ]);
    expect(manifest.nonBindingDependencies).toEqual([
      {
        moduleId: 'returns',
        name: 'returnRefundReadPort',
        kind: 'degrades-without',
        whenAbsent: expect.any(String),
        reason: expect.any(String),
      },
      {
        moduleId: 'admin_notifications',
        name: 'adminNotificationRecordPort',
        kind: 'degrades-without',
        whenAbsent: expect.any(String),
        reason: expect.any(String),
      },
      {
        moduleId: 'product_visibility_rules',
        name: 'adminProductVisibilityPort',
        kind: 'degrades-without',
        whenAbsent: expect.any(String),
        reason: expect.any(String),
      },
    ]);
  });

  /**
   * The exact list, so a setting nobody looked at fails here: none may make a decision about a review
   * depend on its rating (FR-005, FR-094).
   */
  it('has exactly these settings, none of them about the rating', () => {
    const settings = manifest.settings!.settings;
    expect(
      settings.map(({ code, valueType, defaultValue, enumOptions }) => ({
        code,
        valueType,
        defaultValue,
        enumOptions,
      })),
    ).toEqual([
      { code: 'product_reviews.enabled', valueType: 'boolean', defaultValue: false, enumOptions: undefined },
      { code: 'product_reviews.channel_enabled', valueType: 'boolean', defaultValue: true, enumOptions: undefined },
      { code: 'product_reviews.submission_policy', valueType: 'string', defaultValue: 'signed_in', enumOptions: ['signed_in', 'verified_buyers'] },
      {
        code: 'product_reviews.moderation_mode',
        valueType: 'string',
        defaultValue: 'manual',
        enumOptions: ['manual', 'auto_approve_verified', 'auto_approve_all'],
      },
      { code: 'product_reviews.channel_pool', valueType: 'string', defaultValue: 'own', enumOptions: ['own', 'shared'] },
      { code: 'product_reviews.language_display', valueType: 'string', defaultValue: 'all', enumOptions: ['all', 'page_language'] },
      { code: 'product_reviews.page_size', valueType: 'number', defaultValue: 10, enumOptions: undefined },
      { code: 'product_reviews.listing_stars', valueType: 'boolean', defaultValue: true, enumOptions: undefined },
      { code: 'product_reviews.verification_statement', valueType: 'json', defaultValue: {}, enumOptions: undefined },
      { code: 'product_reviews.blocked_terms', valueType: 'string_list', defaultValue: [], enumOptions: undefined },
      { code: 'product_reviews.notify_pending', valueType: 'boolean', defaultValue: true, enumOptions: undefined },
      { code: 'product_reviews.requests_enabled', valueType: 'boolean', defaultValue: false, enumOptions: undefined },
      { code: 'product_reviews.request_trigger_status', valueType: 'string', defaultValue: 'completed', enumOptions: undefined },
      { code: 'product_reviews.request_delay_days', valueType: 'number', defaultValue: 7, enumOptions: undefined },
    ]);
    // Chosen from `orders`' statuses, not typed (issue #3133).
    expect(settings.filter((setting) => setting.referenceSource !== undefined).map(({ code, referenceSource }) => [code, referenceSource])).toEqual([
      ['product_reviews.request_trigger_status', 'orders.status'],
    ]);
    for (const setting of settings) expect(setting.groupCode, setting.code).toBe('product_reviews');
    expect(manifest.settings!.groups.map((group) => group.code)).toEqual(['product_reviews']);
  });

  it('declares its permissions, and moderating and importing require reading', () => {
    expect(manifest.permissions).toEqual([
      { code: 'product_reviews:read', label: 'View product reviews', module: 'product_reviews' },
      { code: 'product_reviews:moderate', label: 'Moderate product reviews', module: 'product_reviews', requires: ['product_reviews:read'] },
      { code: 'product_reviews:import', label: 'Import product reviews', module: 'product_reviews', requires: ['product_reviews:read'] },
    ]);
  });

  // Its palette actions, and the screens they open, are held by `src/admin/index.test.ts` (PR B4).

  it('declares the error codes its storefront and admin routes raise', () => {
    expect((manifest.errorCodes ?? []).map((entry) => entry.code)).toEqual([
      'PRODUCT_REVIEW_NOT_FOUND',
      'PRODUCT_REVIEW_ALREADY_EXISTS',
      'PRODUCT_REVIEW_PURCHASE_REQUIRED',
      'PRODUCT_REVIEW_RATE_LIMITED',
      'PRODUCT_REVIEWS_NOT_OFFERED',
      'PRODUCT_REVIEW_ON_BEHALF_REFUSED',
      'PRODUCT_REVIEW_OWN_REVIEW',
      'PRODUCT_REVIEW_INVALID_TRANSITION',
      'PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED',
      'PRODUCT_REVIEW_REQUESTS_NOT_OFFERED',
      'PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY',
    ]);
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
        freeze: 'guarded',
        references: [
          { entity: 'ProductReview', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewReport', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewRequest', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ]);
  });

  it('ships its bundles and its pages from the package root', () => {
    expect(manifest.i18n).toEqual({ bundlesDir: 'i18n' });
    expect(manifest.docs).toEqual({ dir: 'docs' });
  });
});
