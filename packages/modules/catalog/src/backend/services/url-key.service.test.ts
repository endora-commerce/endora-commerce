import { describe, expect, it } from 'vitest';
import { effectiveKeyAt, formerKeysInChannel, keysInChannel, usedKeysInChannel } from './url-key.service.js';

/**
 * Feature 174 (T039; `contracts/url-keys.md` §1) — the two definitions every key check reads.
 * Replaces the 163 planner's unit test: the planner is gone, the checks run under the locks in
 * `UrlKeyService.lockAndCheck` and are held by `backend/test/integration/catalog/url-keys-three-levels.test.ts`.
 */
const C = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';
const channel = { id: C, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };

describe('effectiveKeyAt — C×L → C → slug', () => {
  const rows = [
    { salesChannelId: C, languageCode: 'pl-PL', key: 'wiertarka' },
    { salesChannelId: C, languageCode: null, key: 'drill-c' },
    { salesChannelId: D, languageCode: 'en-US', key: 'drill-d' },
  ];
  it('takes the C×L row, case-insensitively', () => {
    expect(effectiveKeyAt(rows, 'drill', C, 'PL-pl')).toBe('wiertarka');
  });
  it('else the channel row', () => {
    expect(effectiveKeyAt(rows, 'drill', C, 'en-US')).toBe('drill-c');
  });
  it('else the slug', () => {
    expect(effectiveKeyAt(rows, 'drill', D, 'pl-PL')).toBe('drill');
  });
});

describe('keysInChannel — every row of C, plus the slug where C uses it', () => {
  it('includes the slug while some language falls back to it', () => {
    const rows = [{ salesChannelId: C, languageCode: 'pl-PL', key: 'wiertarka' }];
    expect([...keysInChannel(rows, 'drill', channel, C)].sort()).toEqual(['drill', 'wiertarka']);
  });
  it('excludes the slug once every language has its own key, and keeps orphan rows', () => {
    const rows = [
      { salesChannelId: C, languageCode: null, key: 'drill-c' },
      { salesChannelId: C, languageCode: 'fr-FR', key: 'perceuse' },
    ];
    expect([...keysInChannel(rows, 'drill', channel, C)].sort()).toEqual(['drill-c', 'perceuse']);
  });
  it('without the channel record (an orphan channel) is the rows alone', () => {
    expect([...keysInChannel([{ salesChannelId: D, languageCode: null, key: 'x' }], 'drill', undefined, D)]).toEqual(['x']);
  });
});

describe('usedKeysInChannel — the keys some language of C uses (issue #3267)', () => {
  const covered = [
    { salesChannelId: C, languageCode: null, key: 'drill-c' },
    { salesChannelId: C, languageCode: 'pl-PL', key: 'wiertarka' },
    { salesChannelId: C, languageCode: 'en-US', key: 'drill-en' },
  ];
  it('leaves out a Channel key every language overrides, which stays one of the keys', () => {
    expect([...usedKeysInChannel(covered, 'drill', channel, C)].sort()).toEqual(['drill-en', 'wiertarka']);
    expect(keysInChannel(covered, 'drill', channel, C).has('drill-c')).toBe(true);
  });
  it('leaves out the key of a language the channel does not offer', () => {
    const rows = [{ salesChannelId: C, languageCode: 'fr-FR', key: 'perceuse' }];
    expect([...usedKeysInChannel(rows, 'drill', channel, C)]).toEqual(['drill']);
  });
  it('without the channel record counts every row', () => {
    expect([...usedKeysInChannel([{ salesChannelId: D, languageCode: null, key: 'x' }], 'drill', undefined, D)]).toEqual(['x']);
  });
});

describe('formerKeysInChannel — which addresses need a redirect after a write', () => {
  const pl = { salesChannelId: C, languageCode: 'pl-PL', key: 'wiertarka' };
  const en = { salesChannelId: C, languageCode: 'en-US', key: 'drill-en' };
  const former = (before: Array<typeof pl | { salesChannelId: string; languageCode: null; key: string }>, after: typeof before) =>
    formerKeysInChannel({ rows: before, slug: 'drill' }, { rows: after, slug: 'drill' }, channel, C).map((f) => `${f.languageCode} ${f.key}`);

  it('none while a language still uses the shared key', () => {
    expect(former([], [pl])).toEqual([]);
  });
  it('the slug in every language once the last one stops using it', () => {
    expect(former([pl], [pl, en])).toEqual(['pl-PL drill', 'en-US drill']);
  });
  it('a key of one language in that language alone', () => {
    expect(former([pl, en], [{ ...pl, key: 'wiertarka-2' }, en])).toEqual(['pl-PL wiertarka']);
  });
  it('none when nothing changed', () => {
    expect(former([pl, en], [pl, en])).toEqual([]);
  });
});
