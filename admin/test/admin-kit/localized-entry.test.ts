import { describe, expect, it } from 'vitest';
import { pickLocalizedEntry } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #2602 — the entry of one language out of a per-language map whose
 * values are not strings (a block's or template's Puck trees, keyed by
 * language tag), in `pickLocalized`'s order: the exact tag, a tag of the same
 * primary language, `en-US`, `en`, then any entry. A missing value (`null`,
 * `undefined`, not an object) never answers.
 */

const en = { content: [{ type: 'Heading', props: { text: 'Hello' } }] };
const pl = { content: [{ type: 'Heading', props: { text: 'Cześć' } }] };
const de = { content: [{ type: 'Heading', props: { text: 'Hallo' } }] };

describe('pickLocalizedEntry', () => {
  it('answers the exact tag', () => {
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en, 'de-DE': de }, 'en-US')).toBe(en);
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en, 'de-DE': de }, 'pl-PL')).toBe(pl);
  });

  it('answers a tag of the same primary language', () => {
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en, 'de-DE': de }, 'de')).toBe(de);
    expect(pickLocalizedEntry({ 'pl-PL': pl, en, de }, 'de-AT')).toBe(de);
  });

  it('falls back to en-US, then en, then any entry', () => {
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en }, 'de-DE')).toBe(en);
    expect(pickLocalizedEntry({ 'pl-PL': pl, en }, 'de-DE')).toBe(en);
    expect(pickLocalizedEntry({ 'pl-PL': pl }, 'de-DE')).toBe(pl);
  });

  it('takes en-US first when no language is given', () => {
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en }, null)).toBe(en);
    expect(pickLocalizedEntry({ 'pl-PL': pl, 'en-US': en }, undefined)).toBe(en);
  });

  it('skips missing values and answers null when there is no entry', () => {
    expect(pickLocalizedEntry({ 'de-DE': null, 'pl-PL': pl }, 'de-DE')).toBe(pl);
    expect(pickLocalizedEntry({ 'de-DE': undefined, 'en-US': 'not a tree' }, 'de-DE')).toBeNull();
    expect(pickLocalizedEntry({}, 'de-DE')).toBeNull();
  });
});
