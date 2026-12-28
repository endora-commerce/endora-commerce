import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { InlineRichText, LanguageRecord } from '@endora-commerce/contracts';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NewsletterConsentCatalog, assertConsentsGiven } from './consent-catalog.service.js';

/**
 * `specs/196-newsletter-consents/` T014 — which consents apply to a request,
 * in which language their text is shown, and what a submission is missing
 * (FR-003, FR-004, FR-008, FR-009, FR-023; research R-6).
 */

const CHANNEL_A = '19400000-0000-4000-8000-00000000a001';
const CHANNEL_B = '19400000-0000-4000-8000-00000000b001';

function text(words: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
}

function definition(overrides: Partial<NewsletterConsentDefinition> & { code: string; id: string }): NewsletterConsentDefinition {
  return Object.assign(new NewsletterConsentDefinition(), {
    type: 'marketing',
    texts: { 'en-US': text(`${overrides.code} EN`) },
    required: false,
    active: true,
    position: 0,
    ...overrides,
  });
}

function harness(options: {
  definitions: NewsletterConsentDefinition[];
  /** Definition id → the channels it is bound to; absent = unbound (every channel). */
  bindings?: Record<string, string[]>;
  defaultLanguage?: string | null;
  policyUrls?: Record<string, string>;
}) {
  const em = {
    async find(entity: unknown, where: Record<string, unknown>) {
      if (entity !== NewsletterConsentDefinition) throw new Error('unexpected entity');
      return options.definitions.filter((row) =>
        Object.entries(where).every(([key, value]) => (row as unknown as Record<string, unknown>)[key] === value),
      );
    },
  } as unknown as EntityManager;
  const calls: Array<{ channelId: string; entityType: string; ids: readonly string[] }> = [];
  const membership = {
    async filterEntityIdsAvailableInChannel(channelId: string, entityType: string, ids: readonly string[]) {
      calls.push({ channelId, entityType, ids });
      return ids.filter((id) => {
        const bound = options.bindings?.[id];
        return bound === undefined || bound.length === 0 || bound.includes(channelId);
      });
    },
  };
  const defaultLanguage = options.defaultLanguage === undefined ? 'en-US' : options.defaultLanguage;
  const languages = {
    async getDefault(): Promise<LanguageRecord | null> {
      return defaultLanguage === null ? null : ({ code: defaultLanguage } as LanguageRecord);
    },
  };
  const catalog = new NewsletterConsentCatalog({
    emFactory: () => em,
    membership,
    languages,
    privacyPolicyUrl: async (channelId) => options.policyUrls?.[channelId] ?? null,
  });
  return { catalog, calls };
}

const MARKETING = definition({
  id: '19400000-0000-4000-8000-000000000001',
  code: 'newsletter_marketing',
  required: true,
  position: 1,
  texts: { 'en-US': text('marketing EN'), 'pl-PL': text('marketing PL') },
});
const PRIVACY = definition({
  id: '19400000-0000-4000-8000-000000000002',
  code: 'privacy_policy',
  type: 'privacy',
  required: true,
  position: 0,
});
const PROFILING = definition({
  id: '19400000-0000-4000-8000-000000000003',
  code: 'profiling',
  position: 2,
});
const RETIRED = definition({
  id: '19400000-0000-4000-8000-000000000004',
  code: 'retired',
  required: true,
  active: false,
  position: 3,
});

describe('NewsletterConsentCatalog.applicable (T014)', () => {
  it('lists active definitions only, by position then code, narrowed through the membership accessor', async () => {
    const tie = definition({ id: '19400000-0000-4000-8000-000000000005', code: 'a_tie', position: 2 });
    const { catalog, calls } = harness({ definitions: [MARKETING, PROFILING, RETIRED, PRIVACY, tie] });
    const list = await catalog.applicable(CHANNEL_A);
    expect(list.map((d) => d.code)).toEqual(['privacy_policy', 'newsletter_marketing', 'a_tie', 'profiling']);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.channelId).toBe(CHANNEL_A);
    expect(calls[0]!.entityType).toBe('newsletter-consent-definition');
  });

  it('shows a channel-bound definition on its channel only, and an unbound one everywhere', async () => {
    const { catalog } = harness({
      definitions: [MARKETING, PRIVACY],
      bindings: { [PRIVACY.id]: [CHANNEL_A] },
    });
    expect((await catalog.applicable(CHANNEL_A)).map((d) => d.code)).toEqual(['privacy_policy', 'newsletter_marketing']);
    expect((await catalog.applicable(CHANNEL_B)).map((d) => d.code)).toEqual(['newsletter_marketing']);
  });

  it('asks the accessor nothing when there is no active definition', async () => {
    const { catalog, calls } = harness({ definitions: [RETIRED] });
    expect(await catalog.applicable(CHANNEL_A)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('NewsletterConsentCatalog.publicList (T014)', () => {
  it('answers the requested language where there is text, else the platform default, and says which', async () => {
    const { catalog } = harness({ definitions: [MARKETING, PRIVACY] });
    expect(await catalog.publicList(CHANNEL_A, 'pl-PL')).toEqual([
      { code: 'privacy_policy', type: 'privacy', required: true, position: 0, text: text('privacy_policy EN'), language: 'en-US' },
      { code: 'newsletter_marketing', type: 'marketing', required: true, position: 1, text: text('marketing PL'), language: 'pl-PL' },
    ]);
  });

  it('answers the platform default language when none is requested', async () => {
    const { catalog } = harness({ definitions: [MARKETING] });
    const [item] = await catalog.publicList(CHANNEL_A, undefined);
    expect(item).toMatchObject({ language: 'en-US', text: text('marketing EN') });
  });

  it('falls back to en-US, not an arbitrary language, when neither the requested nor the default language has text', async () => {
    const seeded = definition({
      id: '19400000-0000-4000-8000-000000000006',
      code: 'seeded',
      texts: { 'cs-CZ': text('seeded CS'), 'en-US': text('seeded EN'), 'pl-PL': text('seeded PL') },
    });
    const { catalog } = harness({ definitions: [seeded], defaultLanguage: 'de-DE' });
    const [item] = await catalog.publicList(CHANNEL_A, 'fr-FR');
    expect(item).toMatchObject({ language: 'en-US', text: text('seeded EN') });
  });

  it('answers the only language held when it is neither requested, default nor en-US', async () => {
    const polishOnly = definition({ id: '19400000-0000-4000-8000-000000000007', code: 'polish_only', texts: { 'pl-PL': text('PL') } });
    const { catalog } = harness({ definitions: [polishOnly], defaultLanguage: 'de-DE' });
    const [item] = await catalog.publicList(CHANNEL_A, undefined);
    expect(item).toMatchObject({ language: 'pl-PL', text: text('PL') });
  });
});

describe('NewsletterConsentCatalog.resolveSubmission (T014)', () => {
  it('reports every missing required code in definition order (FR-008)', async () => {
    const { catalog } = harness({ definitions: [MARKETING, PRIVACY, PROFILING] });
    const result = await catalog.resolveSubmission({ channelId: CHANNEL_A, language: 'en-US', codes: [], enforce: true });
    expect(result.missing).toEqual(['privacy_policy', 'newsletter_marketing']);
    expect(result.grants).toEqual([]);
  });

  it('de-duplicates codes and ignores unknown, inactive and out-of-channel ones (FR-009)', async () => {
    const { catalog } = harness({
      definitions: [MARKETING, PRIVACY, PROFILING, RETIRED],
      bindings: { [PROFILING.id]: [CHANNEL_B] },
    });
    const result = await catalog.resolveSubmission({
      channelId: CHANNEL_A,
      language: 'pl-PL',
      codes: ['newsletter_marketing', 'newsletter_marketing', 'unknown', 'retired', 'profiling', 'Not A Code', 'privacy_policy'],
      enforce: true,
    });
    expect(result.missing).toEqual([]);
    expect(result.grants).toEqual([
      { code: 'privacy_policy', type: 'privacy', text: text('privacy_policy EN'), language: 'en-US' },
      { code: 'newsletter_marketing', type: 'marketing', text: text('marketing PL'), language: 'pl-PL' },
    ]);
  });

  it('never reports a missing code when not enforcing (FR-023)', async () => {
    const { catalog } = harness({ definitions: [MARKETING, PRIVACY] });
    const result = await catalog.resolveSubmission({ channelId: CHANNEL_A, language: undefined, codes: ['newsletter_marketing'], enforce: false });
    expect(result.missing).toEqual([]);
    expect(result.grants.map((g) => g.code)).toEqual(['newsletter_marketing']);
  });

  it('requires nothing when there is no definition (US1-6)', async () => {
    const { catalog } = harness({ definitions: [] });
    expect(await catalog.resolveSubmission({ channelId: CHANNEL_A, language: 'en-US', codes: ['x'], enforce: true })).toEqual({
      missing: [],
      grants: [],
    });
  });
});

describe('assertConsentsGiven (FR-008)', () => {
  it('passes a submission that left nothing required out', () => {
    expect(() => assertConsentsGiven([])).not.toThrow();
  });

  it('refuses 422 NEWSLETTER_CONSENT_REQUIRED naming every missing code in definition order', () => {
    let caught: unknown;
    try {
      assertConsentsGiven(['privacy_policy', 'newsletter_marketing']);
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      statusCode: 422,
      code: 'NEWSLETTER_CONSENT_REQUIRED',
      details: { missingConsentCodes: ['privacy_policy', 'newsletter_marketing'] },
    });
  });
});

describe('the link of a consent nobody has reviewed yet (issue #3179)', () => {
  const linked = (href?: string): InlineRichText => ({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Privacy Policy', ...(href ? { marks: [{ type: 'link' as const, attrs: { href } }] } : {}) }],
      },
    ],
  });
  const own = (reviewedAt: Date | null) => definition({ ...MARKETING, reviewedAt, texts: { 'en-US': linked('/privacy-policy') } });
  const policyUrls = { [CHANNEL_A]: 'https://shop.example/pp' };

  it('leads to the privacy policy of the channel, and is no link where the channel has none', async () => {
    const { catalog } = harness({ definitions: [own(null)], policyUrls });
    expect((await catalog.publicList(CHANNEL_A, undefined))[0]!.text).toEqual(linked('https://shop.example/pp'));
    expect((await catalog.publicList(CHANNEL_B, undefined))[0]!.text).toEqual(linked());
  });

  it('is recorded with a consent as it was shown', async () => {
    const { catalog } = harness({ definitions: [own(null)], policyUrls });
    const { grants } = await catalog.resolveSubmission({ channelId: CHANNEL_A, language: undefined, codes: [MARKETING.code], enforce: true });
    expect(grants[0]!.text).toEqual(linked('https://shop.example/pp'));
  });

  it('is the operator\'s own once they have saved the consent', async () => {
    const { catalog } = harness({ definitions: [own(new Date())], policyUrls });
    expect((await catalog.publicList(CHANNEL_A, undefined))[0]!.text).toEqual(linked('/privacy-policy'));
  });
});
