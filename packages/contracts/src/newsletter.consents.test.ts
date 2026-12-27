import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './errors.js';
import { FORM_CONSENT_KINDS } from './forms.js';
import {
  NEWSLETTER_CONSENT_CODE_RE,
  NEWSLETTER_CONSENT_SOURCES,
  NEWSLETTER_CONSENT_TYPES,
  NEWSLETTER_DEFAULT_CONSENT_CODE,
  NEWSLETTER_SUBSCRIBER_CSV_COLUMNS,
  createNewsletterConsentDefinitionRequestSchema,
  createSubscriberRequestSchema,
  moveNewsletterConsentDefinitionRequestSchema,
  newsletterConsentCodeSchema,
  newsletterConsentCodesInputSchema,
  newsletterConsentDefinitionListResponseSchema,
  newsletterConsentDefinitionSchema,
  newsletterConsentRequiredDetailsSchema,
  newsletterConsentTextsSchema,
  newsletterSubscribeRequestSchema,
  publicNewsletterConsentSchema,
  publicNewsletterConsentsQuerySchema,
  publicNewsletterConsentsResponseSchema,
  selfSubscribeRequestSchema,
  subscriberConsentCsvEntrySchema,
  subscriberConsentRecordSchema,
  subscriberDetailSchema,
  subscriberListQuerySchema,
  updateNewsletterConsentDefinitionRequestSchema,
} from './newsletter.js';

/**
 * `specs/196-newsletter-consents/` T002 — the consent vocabulary and shapes of
 * `contracts/newsletter-consents.contract.md` §1–§5 and §7.
 */

const UUID = '6a1f2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const TEXT = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'I agree.' }] }] };

describe('consent vocabulary (§1)', () => {
  it('uses the forms module consent kinds as its types', () => {
    expect(NEWSLETTER_CONSENT_TYPES).toBe(FORM_CONSENT_KINDS);
    expect([...NEWSLETTER_CONSENT_TYPES].sort()).toEqual(['marketing', 'privacy', 'terms']);
  });

  it('accepts a tag-shaped code and refuses anything else', () => {
    expect(newsletterConsentCodeSchema.safeParse('newsletter_marketing').success).toBe(true);
    expect(newsletterConsentCodeSchema.safeParse('a1').success).toBe(true);
    for (const bad of ['', '1abc', 'Abc', 'with-dash', 'with space', 'a'.repeat(65)]) {
      expect(newsletterConsentCodeSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(NEWSLETTER_CONSENT_CODE_RE.test('privacy_policy')).toBe(true);
  });

  it('names the six sources and the seeded default code', () => {
    expect(NEWSLETTER_CONSENT_SOURCES).toEqual(['cms-block', 'storefront', 'registration', 'account', 'admin', 'api']);
    expect(NEWSLETTER_DEFAULT_CONSENT_CODE).toBe('newsletter_marketing');
  });

  it('requires at least one language in a text map', () => {
    expect(newsletterConsentTextsSchema.safeParse({}).success).toBe(false);
    expect(newsletterConsentTextsSchema.safeParse({ 'en-US': TEXT }).success).toBe(true);
  });

  it('reads ticked codes leniently: malformed codes pass, more than 32 do not', () => {
    expect(newsletterConsentCodesInputSchema.safeParse(['NOT A CODE', 'x-y']).success).toBe(true);
    expect(newsletterConsentCodesInputSchema.safeParse(Array.from({ length: 33 }, (_, i) => `c${i}`)).success).toBe(
      false,
    );
  });
});

describe('public read (§2)', () => {
  const item = { code: 'newsletter_marketing', type: 'marketing', required: true, position: 0, text: TEXT, language: 'en-US' };

  it('accepts exactly the FR-004 members and refuses anything else', () => {
    expect(publicNewsletterConsentSchema.safeParse(item).success).toBe(true);
    expect(publicNewsletterConsentSchema.safeParse({ ...item, id: UUID }).success).toBe(false);
    expect(publicNewsletterConsentSchema.safeParse({ ...item, active: true }).success).toBe(false);
    expect(publicNewsletterConsentsResponseSchema.safeParse({ items: [item] }).success).toBe(true);
  });

  it('takes an optional language', () => {
    expect(publicNewsletterConsentsQuerySchema.parse({})).toEqual({});
    expect(publicNewsletterConsentsQuerySchema.parse({ language: 'pl-PL' })).toEqual({ language: 'pl-PL' });
  });
});

describe('subscribe requests (§3)', () => {
  it('accepts consents and language on the public subscribe and strips client-sent text', () => {
    const parsed = newsletterSubscribeRequestSchema.parse({
      email: 'a@example.test',
      channelCode: 'default',
      consents: ['newsletter_marketing', 'Not-A-Code'],
      language: 'pl-PL',
      text: 'I agree to everything',
      given: true,
    });
    expect(parsed.consents).toEqual(['newsletter_marketing', 'Not-A-Code']);
    expect(parsed.language).toBe('pl-PL');
    expect(parsed).not.toHaveProperty('text');
    expect(parsed).not.toHaveProperty('given');
  });

  it('keeps every old payload valid', () => {
    expect(newsletterSubscribeRequestSchema.safeParse({ email: 'a@example.test', channelCode: 'default' }).success).toBe(
      true,
    );
    expect(selfSubscribeRequestSchema.safeParse({}).success).toBe(true);
    expect(createSubscriberRequestSchema.safeParse({ email: 'a@example.test' }).success).toBe(true);
  });

  it('accepts consents and language on the self subscribe, and consents on the admin create', () => {
    expect(selfSubscribeRequestSchema.parse({ consents: ['a'], language: 'en-US', text: 'x' })).toEqual({
      consents: ['a'],
      language: 'en-US',
    });
    expect(createSubscriberRequestSchema.parse({ email: 'a@example.test', consents: ['a'] }).consents).toEqual(['a']);
  });
});

describe('refusal details (§4)', () => {
  it('names at least one missing code and nothing else', () => {
    expect(newsletterConsentRequiredDetailsSchema.safeParse({ missingConsentCodes: ['privacy_policy'] }).success).toBe(
      true,
    );
    expect(newsletterConsentRequiredDetailsSchema.safeParse({ missingConsentCodes: [] }).success).toBe(false);
    expect(
      newsletterConsentRequiredDetailsSchema.safeParse({ missingConsentCodes: ['a'], code: 'a' }).success,
    ).toBe(false);
  });

  it('declares the four error codes', () => {
    expect(ERROR_CODES.NEWSLETTER_CONSENT_REQUIRED).toBe('NEWSLETTER_CONSENT_REQUIRED');
    expect(ERROR_CODES.NEWSLETTER_CONSENT_CODE_TAKEN).toBe('NEWSLETTER_CONSENT_CODE_TAKEN');
    expect(ERROR_CODES.NEWSLETTER_CONSENT_GRANTED).toBe('NEWSLETTER_CONSENT_GRANTED');
    expect(ERROR_CODES.NEWSLETTER_CONSENT_TEXT_MISSING).toBe('NEWSLETTER_CONSENT_TEXT_MISSING');
  });
});

describe('admin definitions (§5)', () => {
  const definition = {
    id: UUID,
    code: 'privacy_policy',
    type: 'privacy',
    texts: { 'en-US': TEXT },
    required: true,
    active: true,
    position: 1,
    salesChannelIds: [],
    reviewed: true,
    granted: false,
    untranslatedLanguages: ['pl-PL'],
    version: 1,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  };

  it('parses a definition and a list response', () => {
    expect(newsletterConsentDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(
      newsletterConsentDefinitionListResponseSchema.safeParse({
        items: [definition],
        defaultLanguage: 'en-US',
        languages: ['en-US', 'pl-PL'],
      }).success,
    ).toBe(true);
  });

  it('defaults the create flags and channels', () => {
    expect(
      createNewsletterConsentDefinitionRequestSchema.parse({ code: 'privacy_policy', type: 'privacy', texts: { 'en-US': TEXT } }),
    ).toEqual({
      code: 'privacy_policy',
      type: 'privacy',
      texts: { 'en-US': TEXT },
      required: false,
      active: true,
      salesChannelIds: [],
    });
  });

  it('refuses a code on update (immutable) and requires the expected version', () => {
    expect(updateNewsletterConsentDefinitionRequestSchema.safeParse({ code: 'x', expectedVersion: 1 }).success).toBe(
      false,
    );
    expect(updateNewsletterConsentDefinitionRequestSchema.safeParse({ required: true }).success).toBe(false);
    expect(updateNewsletterConsentDefinitionRequestSchema.safeParse({ required: true, expectedVersion: 1 }).success).toBe(
      true,
    );
  });

  it('moves to a non-negative position', () => {
    expect(moveNewsletterConsentDefinitionRequestSchema.safeParse({ position: 0, expectedVersion: 1 }).success).toBe(true);
    expect(moveNewsletterConsentDefinitionRequestSchema.safeParse({ position: -1, expectedVersion: 1 }).success).toBe(
      false,
    );
  });
});

describe('subscriber evidence and CSV (§6, §7)', () => {
  it('keeps the first eight export columns in name and order and appends consents and the language', () => {
    expect(NEWSLETTER_SUBSCRIBER_CSV_COLUMNS.slice(0, 8)).toEqual([
      'email',
      'status',
      'tags',
      'source',
      'consentAt',
      'unsubscribedAt',
      'unsubscribeReason',
      'customFields',
    ]);
    expect(NEWSLETTER_SUBSCRIBER_CSV_COLUMNS.slice(8)).toEqual(['consents', 'language']);
  });

  it('carries no text in a CSV entry', () => {
    const entry = {
      code: 'a',
      type: 'marketing',
      language: 'en-US',
      salesChannelId: null,
      grantedAt: '2026-12-02T10:00:00.000Z',
      withdrawnAt: null,
    };
    expect(subscriberConsentCsvEntrySchema.safeParse(entry).success).toBe(true);
    expect(subscriberConsentCsvEntrySchema.safeParse({ ...entry, text: TEXT }).success).toBe(false);
  });

  it('parses a consent record with its text and source', () => {
    expect(
      subscriberConsentRecordSchema.safeParse({
        id: UUID,
        code: 'a',
        type: 'marketing',
        text: TEXT,
        language: 'en-US',
        salesChannelId: null,
        grantedAt: '2026-12-02T10:00:00.000Z',
        source: 'cms-block',
        withdrawnAt: null,
      }).success,
    ).toBe(true);
  });

  it('carries the consent records and the pre-feature flag on the subscriber detail (US4-1, US4-2)', () => {
    const detail = {
      id: UUID,
      email: 'a@example.test',
      status: 'active',
      source: 'storefront',
      salesChannelId: null,
      tags: [],
      consentAt: '2026-12-02T10:00:00.000Z',
      createdAt: '2026-12-02T10:00:00.000Z',
      customerAccountId: null,
      verifiedBy: null,
      customFields: {},
      confirmedAt: null,
      unsubscribedAt: null,
      unsubscribeReason: null,
      deactivatedAt: null,
      language: null,
      version: 1,
      updatedAt: '2026-12-02T10:00:00.000Z',
    };
    const record = {
      id: UUID,
      code: 'a',
      type: 'marketing',
      text: TEXT,
      language: 'en-US',
      salesChannelId: null,
      grantedAt: '2026-12-02T10:00:00.000Z',
      source: 'account',
      withdrawnAt: null,
    };
    const parsed = subscriberDetailSchema.parse({ ...detail, consents: [record], consentWithoutRecords: false });
    expect(parsed.consents).toHaveLength(1);
    expect(parsed.consentWithoutRecords).toBe(false);
    expect(subscriberDetailSchema.safeParse(detail).success).toBe(false);
  });

  it('filters the list by a missing consent code (FR-024)', () => {
    expect(subscriberListQuerySchema.parse({ missingConsent: 'newsletter_marketing' }).missingConsent).toBe(
      'newsletter_marketing',
    );
    expect(subscriberListQuerySchema.parse({}).missingConsent).toBeUndefined();
    expect(subscriberListQuerySchema.safeParse({ missingConsent: 'Not A Code' }).success).toBe(false);
  });
});
