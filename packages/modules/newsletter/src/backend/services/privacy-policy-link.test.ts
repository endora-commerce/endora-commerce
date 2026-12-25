import { describe, expect, it } from 'vitest';
import type { InlineRichText } from '@endora-commerce/contracts';
import { SettingNotRegistered } from '@endora-commerce/platform/kernel';
import { readPrivacyPolicyUrl, withPrivacyPolicyLink } from './privacy-policy-link.js';

/** Issue #3179 — the platform's own consent links to a page the shop has, or to none. */

const text = (href: string): InlineRichText => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'I have read the ' },
        { type: 'text', text: 'Privacy Policy', marks: [{ type: 'bold' }, { type: 'link', attrs: { href, target: null } }] },
        { type: 'hardBreak' },
        { type: 'text', text: '.' },
      ],
    },
  ],
});
const marksOf = (value: InlineRichText) => (value.content[0]!.content![1] as { marks?: unknown }).marks;

describe('withPrivacyPolicyLink', () => {
  it('leads the placeholder link to the given address', () => {
    expect(withPrivacyPolicyLink(text('/privacy-policy'), 'https://shop.example/pp')).toEqual(text('https://shop.example/pp'));
  });

  it('keeps the words and their other marks, and drops the link, without an address', () => {
    const shown = withPrivacyPolicyLink(text('/privacy-policy'), null);
    expect(marksOf(shown)).toEqual([{ type: 'bold' }]);
    expect(shown.content[0]!.content).toHaveLength(4);
  });

  it('leaves any other link as it is', () => {
    expect(withPrivacyPolicyLink(text('/terms'), null)).toEqual(text('/terms'));
  });
});

describe('readPrivacyPolicyUrl', () => {
  const settings = (get: () => Promise<unknown>) => ({ get }) as unknown as Parameters<typeof readPrivacyPolicyUrl>[0];

  it.each([
    [' https://shop.example/pp ', 'https://shop.example/pp'],
    ['', null],
    ['javascript:alert(1)', null],
  ])('reads %j as %j', async (stored, expected) => {
    expect(await readPrivacyPolicyUrl(settings(async () => stored), 'channel')).toBe(expected);
  });

  it('answers none where the setting is not there, and passes any other failure on', async () => {
    expect(await readPrivacyPolicyUrl(settings(async () => { throw new SettingNotRegistered('x'); }), 'channel')).toBeNull();
    await expect(readPrivacyPolicyUrl(settings(async () => { throw new Error('down'); }), 'channel')).rejects.toThrow('down');
  });
});
