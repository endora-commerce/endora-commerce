import { describe, expect, it } from 'vitest';
import { categoryKeyOfLogicalPath, liveCategoryKeysAt } from './category-storefront-paths.js';

/**
 * Feature 214 (T015, the pure half; `contracts/ports-and-events.md` §4, research R-4) — which keys
 * are a live address of a category at (C, L): its effective key at L, its Channel key and its Global
 * key (resolve steps 1–2), never a key that is only another language's effective key (step 3). The
 * database half — reachability, every channel, paging — is
 * `backend/test/integration/catalog/category-storefront-paths.test.ts`.
 */

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';

describe('liveCategoryKeysAt', () => {
  const rows = [
    { salesChannelId: C1, languageCode: 'en-US', key: 'drills' },
    { salesChannelId: C1, languageCode: null, key: 'wiertarki-web' },
    { salesChannelId: C2, languageCode: null, key: 'b2b-drills' },
  ];

  it('at a language with its own key: that key, the overridden Channel key and the overridden Global key', () => {
    expect(liveCategoryKeysAt(rows, 'wiertarki', C1, 'en-US')).toEqual(new Set(['drills', 'wiertarki-web', 'wiertarki']));
  });

  it('never another language\'s Channel × language key', () => {
    expect(liveCategoryKeysAt(rows, 'wiertarki', C1, 'pl-PL')).toEqual(new Set(['wiertarki-web', 'wiertarki']));
  });

  it('ignores another channel\'s rows and matches the language case-insensitively', () => {
    expect(liveCategoryKeysAt(rows, 'wiertarki', C1, 'EN-us').has('b2b-drills')).toBe(false);
    expect(liveCategoryKeysAt(rows, 'wiertarki', C1, 'EN-us').has('drills')).toBe(true);
    expect(liveCategoryKeysAt([], 'wiertarki', C2, 'en-US')).toEqual(new Set(['wiertarki']));
  });
});

describe('categoryKeyOfLogicalPath', () => {
  it('reads the key back from /c/<encoded key>', () => {
    expect(categoryKeyOfLogicalPath('/c/drills')).toBe('drills');
    expect(categoryKeyOfLogicalPath('/c/a%2Fb')).toBe('a/b');
  });

  it('answers null for any other path', () => {
    expect(categoryKeyOfLogicalPath('/p/drills')).toBeNull();
    expect(categoryKeyOfLogicalPath('/c/')).toBeNull();
    expect(categoryKeyOfLogicalPath('/c/a/b')).toBeNull();
    expect(categoryKeyOfLogicalPath('/c/%E0%A4%A')).toBeNull();
  });
});
