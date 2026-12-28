import { describe, expect, it } from 'vitest';
import {
  CATEGORY_CHANNEL_URL_KEYS_MAX,
  CATEGORY_CONFIRM_REDIRECT_SHADOWS_MAX,
  categoryChannelUrlKeyWriteSchema,
  categoryConfirmRedirectShadowsSchema,
  categoryKeyResolutionSchema,
  categoryLogicalPath,
  categoryPagePathsSchema,
  categoryPath,
  categorySlugTakenDetailsSchema,
  categoryUrlKeySchema,
  categoryUrlKeyShadowsRedirectDetailsSchema,
  categoryUrlKeyTakenDetailsSchema,
  categoryUrlKeyWriteOutcomeSchema,
  categoryFormerSpellingUndoResponseSchema,
  categoryUrlKeysResponseSchema,
  normaliseCategoryUrlKey,
} from './category-url-keys.js';

/**
 * Feature 214 (`specs/214-category-url-keys/` T003; `contracts/admin-api.md` §1–§3,
 * `contracts/storefront-api.md` §1–§2, `contracts/ports-and-events.md` §2) — the category URL-key
 * shapes and the one seam every category address is composed by.
 */

const K = '00000000-0000-4000-8000-0000000000a1';
const H = '00000000-0000-4000-8000-0000000000a2';
const C = '00000000-0000-4000-8000-0000000000c1';
const R = '00000000-0000-4000-8000-0000000000f1';

/** The same channel facts the product path vectors use (`product-url-keys.test.ts`). */
const plEn = (prefixDefaultLanguage: boolean) => ({
  languages: ['pl-PL', 'en-US', 'de-DE'],
  defaultLanguage: 'pl-PL',
  prefixDefaultLanguage,
});

describe('categoryUrlKeySchema — the key grammar (FR-003, I-4)', () => {
  it('accepts lower-case words joined by single hyphens, up to 160 characters', () => {
    for (const key of ['drills', 'power-tools', 'a1-b2', 'x'.repeat(160)]) {
      expect(categoryUrlKeySchema.safeParse(key).success, key).toBe(true);
    }
  });

  it('refuses anything outside the grammar, and 161 characters', () => {
    for (const key of ['', 'Drills', 'power_tools', 'drills.html', '-drills', 'drills-', 'a--b', 'łódź', 'x'.repeat(161)]) {
      expect(categoryUrlKeySchema.safeParse(key).success, key).toBe(false);
    }
  });

  it('normalises input to NFC and lower case before the grammar, as the writer does', () => {
    expect(normaliseCategoryUrlKey('Drills')).toBe('drills');
    expect(categoryUrlKeySchema.safeParse(normaliseCategoryUrlKey('POWER-Tools')).success).toBe(true);
    // A decomposed character is composed first; it still falls outside the ASCII grammar.
    expect(normaliseCategoryUrlKey('Ło\u0301dz')).toBe('łódz');
  });
});

describe('categoryChannelUrlKeyWriteSchema — one own key at a scope (admin-api §1)', () => {
  it('accepts a Channel key (language absent or null), a Channel × language key and { inherit: true }', () => {
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, key: 'drills' }).success).toBe(true);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, languageCode: null, key: 'drills' }).success).toBe(true);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, languageCode: 'en-US', key: 'drills' }).success).toBe(true);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, languageCode: 'en-US', key: { inherit: true } }).success).toBe(true);
  });

  it('refuses a null key, a key outside the grammar, { inherit: false } and a non-uuid channel', () => {
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, key: null }).success).toBe(false);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, key: 'Drills' }).success).toBe(false);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: C, key: { inherit: false } }).success).toBe(false);
    expect(categoryChannelUrlKeyWriteSchema.safeParse({ channelId: 'web', key: 'drills' }).success).toBe(false);
  });

  it('bounds a request at 2 000 entries', () => {
    expect(CATEGORY_CHANNEL_URL_KEYS_MAX).toBe(2000);
  });
});

describe('categoryConfirmRedirectShadowsSchema (ruling OQ-4a)', () => {
  it('takes at most 200 normalised keys', () => {
    expect(CATEGORY_CONFIRM_REDIRECT_SHADOWS_MAX).toBe(200);
    expect(categoryConfirmRedirectShadowsSchema.safeParse(['drills', 'saws']).success).toBe(true);
    expect(categoryConfirmRedirectShadowsSchema.safeParse(Array.from({ length: 200 }, (_, i) => `k${i}`)).success).toBe(true);
    expect(categoryConfirmRedirectShadowsSchema.safeParse(Array.from({ length: 201 }, (_, i) => `k${i}`)).success).toBe(false);
    expect(categoryConfirmRedirectShadowsSchema.safeParse(['Drills']).success).toBe(false);
  });
});

describe('categoryLogicalPath / categoryPath — the only category URL composers', () => {
  it('categoryLogicalPath is /c/<encoded key>, unprefixed', () => {
    expect(categoryLogicalPath('drills')).toBe('/c/drills');
    expect(categoryLogicalPath('a b/c')).toBe('/c/a%20b%2Fc');
  });

  it('prefixes every language when the channel prefixes its default language', () => {
    expect(categoryPath({ key: 'wiertarki', languageCode: 'pl-PL', channel: plEn(true) })).toBe('/pl/c/wiertarki');
    expect(categoryPath({ key: 'drills', languageCode: 'en-US', channel: plEn(true) })).toBe('/en/c/drills');
  });

  it('leaves the default language unprefixed with the setting off; others are prefixed', () => {
    expect(categoryPath({ key: 'wiertarki', languageCode: 'pl-PL', channel: plEn(false) })).toBe('/c/wiertarki');
    expect(categoryPath({ key: 'bohrer', languageCode: 'de-DE', channel: plEn(false) })).toBe('/de/c/bohrer');
  });

  it('URL-encodes the key and never appends ?lang=', () => {
    expect(categoryPath({ key: 'a b/c', languageCode: 'en-US', channel: plEn(true) })).toBe('/en/c/a%20b%2Fc');
    for (const on of [true, false]) {
      for (const languageCode of ['pl-PL', 'en-US']) {
        expect(categoryPath({ key: 'x', languageCode, channel: plEn(on) })).not.toContain('lang=');
      }
    }
  });
});

describe('categoryPagePathsSchema and categoryKeyResolutionSchema (storefront-api §2)', () => {
  const paths = { canonical: '/en/c/drills', alternates: [{ languageCode: 'pl-PL', path: '/pl/c/wiertarki' }], xDefault: '/c/wiertarki' };

  it('requires xDefault', () => {
    expect(categoryPagePathsSchema.safeParse(paths).success).toBe(true);
    const { xDefault: _omitted, ...without } = paths;
    expect(categoryPagePathsSchema.safeParse(without).success).toBe(false);
  });

  it('discriminates a served category from a redirect, and a redirect requires `permanent`', () => {
    expect(
      categoryKeyResolutionSchema.safeParse({ kind: 'category', categoryId: K, key: 'drills', globalKey: 'wiertarki', paths }).success,
    ).toBe(true);
    expect(
      categoryKeyResolutionSchema.safeParse({ kind: 'redirect', key: 'drills', languageCode: 'en-US', path: '/en/c/drills', permanent: true })
        .success,
    ).toBe(true);
    expect(
      categoryKeyResolutionSchema.safeParse({ kind: 'redirect', key: 'drills', languageCode: 'en-US', path: '/en/c/drills' }).success,
    ).toBe(false);
    expect(categoryKeyResolutionSchema.safeParse({ kind: 'category', categoryId: K, key: 'drills', paths }).success).toBe(false);
  });
});

describe('categoryUrlKeysResponseSchema — GET …/categories/:id/url-keys (admin-api §2)', () => {
  const base = {
    globalKey: 'drills',
    channelKeys: [{ channelId: C, languageCode: 'en-US', key: 'power-drills', applies: true }],
    effective: [{ channelId: C, channelCode: 'web', languageCode: 'en-US', key: 'power-drills', source: 'channel_language', path: '/en/c/power-drills' }],
    upgradeRenames: [] as unknown[],
  };

  it('parses with no upgrade renames, and with one carrying reason, tie and the legacy redirect paths', () => {
    expect(categoryUrlKeysResponseSchema.safeParse({ data: base }).success).toBe(true);
    const upgradeRenames = [
      {
        id: R,
        oldSlug: 'Drills',
        newSlug: 'drills',
        renamedAt: '2026-12-17T10:00:00.000Z',
        reason: 'grammar',
        tie: false,
        legacyRedirect: true,
        legacyRedirectPaths: [{ channelId: C, languageCode: 'pl-PL', path: '/pl/c/drills' }],
      },
    ];
    expect(categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames } }).success).toBe(true);
  });

  it('refuses an unknown source, an unknown reason, and a rename without its id', () => {
    expect(
      categoryUrlKeysResponseSchema.safeParse({ data: { ...base, effective: [{ ...base.effective[0], source: 'language' }] } }).success,
    ).toBe(false);
    const rename = {
      id: R,
      oldSlug: 'a',
      newSlug: 'b',
      renamedAt: '2026-12-17T10:00:00.000Z',
      reason: 'grammar',
      tie: true,
      legacyRedirect: false,
      legacyRedirectPaths: [],
    };
    expect(categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames: [rename] } }).success).toBe(true);
    expect(categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames: [{ ...rename, reason: 'case' }] } }).success).toBe(false);
    const { id: _id, ...noId } = rename;
    expect(categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames: [noId] } }).success).toBe(false);
  });

  // Ruling Q1 (2026-12-21; US3 scenario 4) — a tie names the other category; additive, so a rename
  // without `tieWith` (written before the ruling) still parses.
  it('carries the other category of a tie: its id, and its name and key while it exists', () => {
    const O = '33333333-3333-4333-8333-333333333333';
    const rename = {
      id: R,
      oldSlug: 'akcesoria',
      newSlug: 'ogrod-akcesoria',
      renamedAt: '2026-12-17T10:00:00.000Z',
      reason: 'duplicate',
      tie: true,
      legacyRedirect: false,
      legacyRedirectPaths: [],
    };
    const parse = (tieWith: unknown) =>
      categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames: [{ ...rename, tieWith }] } });
    const live = parse({ categoryId: O, category: { name: { 'en-US': 'Accessories', 'pl-PL': 'Akcesoria' }, slug: 'akcesoria' } });
    expect(live.success).toBe(true);
    expect(live.data?.data.upgradeRenames[0]?.tieWith).toEqual({
      categoryId: O,
      category: { name: { 'en-US': 'Accessories', 'pl-PL': 'Akcesoria' }, slug: 'akcesoria' },
    });
    // Deleted since the upgrade: the id stays, the category does not.
    expect(parse({ categoryId: O, category: null }).success).toBe(true);
    // Not a tie, or a tie recorded before the ruling.
    expect(parse(null).success).toBe(true);
    expect(parse({ categoryId: 'not-a-uuid', category: null }).success).toBe(false);
    expect(parse({ categoryId: O }).success).toBe(false);
    expect(parse({ categoryId: O, category: { name: {}, slug: 7 } }).success).toBe(false);
  });

  // FR-030 — a switched-off former spelling says when, and whether the operator can undo it;
  // additive, so a rename without either field still parses.
  it('carries when a former spelling was switched off and whether that can be undone', () => {
    const rename = {
      id: R,
      oldSlug: 'Drills',
      newSlug: 'drills',
      renamedAt: '2026-12-17T10:00:00.000Z',
      reason: 'grammar',
      tie: false,
      legacyRedirect: false,
      legacyRedirectPaths: [],
    };
    const parse = (extra: Record<string, unknown>) =>
      categoryUrlKeysResponseSchema.safeParse({ data: { ...base, upgradeRenames: [{ ...rename, ...extra }] } });
    const off = parse({ legacyRedirectDisabledAt: '2026-12-20T09:00:00.000Z', legacyRedirectUndoable: true });
    expect(off.success).toBe(true);
    expect(off.data?.data.upgradeRenames[0]).toMatchObject({ legacyRedirectDisabledAt: '2026-12-20T09:00:00.000Z', legacyRedirectUndoable: true });
    expect(parse({ legacyRedirectDisabledAt: null, legacyRedirectUndoable: false }).success).toBe(true);
    expect(parse({}).success).toBe(true);
    expect(parse({ legacyRedirectDisabledAt: 'yesterday' }).success).toBe(false);
    expect(parse({ legacyRedirectUndoable: 'yes' }).success).toBe(false);
  });
});

describe('categoryFormerSpellingUndoResponseSchema — POST …/former-spellings/:renameId/disable/undo (FR-030)', () => {
  it('parses the undo result in the shape of the other admin undo routes', () => {
    expect(categoryFormerSpellingUndoResponseSchema.safeParse({ data: { undoStatus: 'reverted', reverted: 1, conflicts: [] } }).success).toBe(true);
    expect(
      categoryFormerSpellingUndoResponseSchema.safeParse({
        data: { undoStatus: 'none', reverted: 0, conflicts: [{ recordId: R, reason: 'changed_since_operation' }] },
      }).success,
    ).toBe(true);
    expect(categoryFormerSpellingUndoResponseSchema.safeParse({ data: { undoStatus: 'done', reverted: 1, conflicts: [] } }).success).toBe(false);
    expect(categoryFormerSpellingUndoResponseSchema.safeParse({ data: { undoStatus: 'reverted', reverted: -1, conflicts: [] } }).success).toBe(false);
  });
});

describe('refusal details (admin-api §3)', () => {
  const conflict = { channelId: C, languageCode: 'en-US', key: 'drills', heldByCategoryId: H, heldByCategoryName: 'Drills' };

  it('CATEGORY_SLUG_TAKEN keeps `slug` for existing clients and names every holder; a Global conflict has a null channel', () => {
    expect(categorySlugTakenDetailsSchema.safeParse({ slug: 'drills', conflicts: [conflict] }).success).toBe(true);
    expect(
      categorySlugTakenDetailsSchema.safeParse({ slug: 'drills', conflicts: [{ ...conflict, channelId: null, languageCode: null }] }).success,
    ).toBe(true);
    expect(categorySlugTakenDetailsSchema.safeParse({ conflicts: [conflict] }).success).toBe(false);
  });

  it('CATEGORY_URL_KEY_TAKEN names the holder by id and name', () => {
    expect(categoryUrlKeyTakenDetailsSchema.safeParse({ conflicts: [conflict] }).success).toBe(true);
    const { heldByCategoryName: _name, ...unnamed } = conflict;
    expect(categoryUrlKeyTakenDetailsSchema.safeParse({ conflicts: [unnamed] }).success).toBe(false);
  });

  it('CATEGORY_URL_KEY_SHADOWS_REDIRECT lists each shadowed address with its rule and effect, no rule target', () => {
    const shadow = { channelId: C, channelCode: 'retail', languageCode: 'en-US', key: 'drills', path: '/en/c/drills', ruleId: R, applies: 'if_not_found' };
    expect(categoryUrlKeyShadowsRedirectDetailsSchema.safeParse({ shadows: [shadow] }).success).toBe(true);
    // The channel is named by code: the same path can be shadowed on several channels (review of PR #2834).
    const { channelCode: _code, ...uncoded } = shadow;
    expect(categoryUrlKeyShadowsRedirectDetailsSchema.safeParse({ shadows: [uncoded] }).success).toBe(false);
    expect(categoryUrlKeyShadowsRedirectDetailsSchema.safeParse({ shadows: [{ ...shadow, languageCode: null }] }).success).toBe(true);
    expect(categoryUrlKeyShadowsRedirectDetailsSchema.safeParse({ shadows: [{ ...shadow, applies: 'sometimes' }] }).success).toBe(false);
  });
});

describe('CategoryUrlKeyWriteOutcome (ports-and-events §2)', () => {
  it('a written key may carry shadow warnings; a skipped one carries its issue', () => {
    expect(categoryUrlKeyWriteOutcomeSchema.safeParse({ channelId: C, languageCode: null, key: 'drills', written: true }).success).toBe(true);
    expect(
      categoryUrlKeyWriteOutcomeSchema.safeParse({
        channelId: C,
        languageCode: 'en-US',
        key: 'drills',
        written: true,
        warnings: [{ kind: 'shadows_redirect', ruleId: R, applies: 'always' }],
      }).success,
    ).toBe(true);
    expect(categoryUrlKeyWriteOutcomeSchema.safeParse({ channelId: null, languageCode: null, key: null, written: true }).success).toBe(true);
    expect(
      categoryUrlKeyWriteOutcomeSchema.safeParse({
        channelId: C,
        languageCode: null,
        key: 'drills',
        written: false,
        issue: { kind: 'current', heldByCategoryId: H },
      }).success,
    ).toBe(true);
    expect(
      categoryUrlKeyWriteOutcomeSchema.safeParse({ channelId: C, languageCode: null, key: 'drills', written: false, issue: { kind: 'limit_reached' } })
        .success,
    ).toBe(true);
    expect(
      categoryUrlKeyWriteOutcomeSchema.safeParse({ channelId: C, languageCode: null, key: 'drills', written: false, issue: { kind: 'redirect' } })
        .success,
    ).toBe(false);
  });
});
