import { describe, expect, it } from 'vitest';
import {
  StorefrontDeltaCache,
  storefrontEntriesOf,
  storefrontRevalidationTags,
  type StorefrontOverrideRow,
} from './storefront-delta.js';

/**
 * Spec 206 WP-7, T071/T072 (FR-008 a, FR-052, FR-054, research R8.4) — what
 * `GET /api/v1/i18n/storefront-overrides` serves: the operator's storefront
 * wording of one language (layers 3–5: overlay files, instance overrides, the
 * resolved channel's overrides), plural groups expanded to suffixed keys, and
 * nothing else — no shipped default, no English fallback, no platform key.
 */

const CH_A = '00000000-0000-4000-8000-00000000000a';
const CH_B = '00000000-0000-4000-8000-00000000000b';

function message(key: string, text: string, salesChannelId: string | null = null, status: StorefrontOverrideRow['status'] = 'current'): StorefrontOverrideRow {
  return { key, shape: 'message', forms: { other: text }, status, salesChannelId };
}

describe('storefrontEntriesOf — layers 3 to 5', () => {
  it('lays the channel over the instance over the overlay', () => {
    const entries = storefrontEntriesOf(
      { 'cart.add': 'Overlay add', 'cart.title': 'Overlay title', 'nav.home': 'Overlay home' },
      [message('cart.add', 'Instance add'), message('cart.title', 'Instance title'), message('cart.title', 'Channel title', CH_A)],
      CH_A,
    );
    expect(entries).toEqual({ 'cart.add': 'Instance add', 'cart.title': 'Channel title', 'nav.home': 'Overlay home' });
  });

  it('never reads a channel row without a channel, nor another channel’s', () => {
    const rows = [message('cart.title', 'Instance'), message('cart.title', 'A only', CH_A)];
    expect(storefrontEntriesOf(undefined, rows, null)).toEqual({ 'cart.title': 'Instance' });
    expect(storefrontEntriesOf(undefined, rows, CH_B)).toEqual({ 'cart.title': 'Instance' });
  });

  it('skips an override that is not applied (incompatible, orphaned)', () => {
    const entries = storefrontEntriesOf(
      { 'cart.add': 'Overlay' },
      [message('cart.add', 'Incompatible', null, 'incompatible'), message('cart.title', 'Orphaned', null, 'orphaned'), message('cart.sum', 'Changed base', null, 'base_changed')],
      null,
    );
    expect(entries).toEqual({ 'cart.add': 'Overlay', 'cart.sum': 'Changed base' });
  });

  it('expands a plural group to suffixed keys and replaces the group beneath as a unit', () => {
    const entries = storefrontEntriesOf(
      { 'cart.items.one': 'o-one', 'cart.items.few': 'o-few', 'cart.items.other': 'o-other' },
      [
        {
          key: 'cart.items',
          shape: 'plural',
          forms: { one: '{count} pozycja', other: '{count} pozycji' },
          status: 'current',
          salesChannelId: null,
        },
      ],
      null,
    );
    expect(entries).toEqual({ 'cart.items.one': '{count} pozycja', 'cart.items.other': '{count} pozycji' });
  });
});

describe('storefrontRevalidationTags — the tags WP-8 reads with', () => {
  it('posts the language tag for an instance change', () => {
    expect(storefrontRevalidationTags('pl', null)).toEqual(['i18n:storefront:pl']);
  });

  it('posts only the channel tag for a channel change', () => {
    expect(storefrontRevalidationTags('pl', 'b2c')).toEqual(['i18n:storefront:pl:b2c']);
  });
});

describe('StorefrontDeltaCache', () => {
  function cache(rows: Record<string, StorefrontOverrideRow[]>, enabled = (language: string) => language !== 'xx') {
    const calls: string[] = [];
    let revision = 7;
    const deltas = new StorefrontDeltaCache({
      load: async (language) => {
        calls.push(language);
        return { revision, rows: rows[language] ?? [] };
      },
      overlay: () => undefined,
      isLanguageEnabled: enabled,
    });
    return { deltas, calls, bump: () => (revision += 1) };
  }

  it('answers the entries, the revision and an ETag, and reads once', async () => {
    const { deltas, calls } = cache({ pl: [message('cart.add', 'Do koszyka')] });
    const first = await deltas.get('pl', null);
    const second = await deltas.get('pl', null);
    expect(first.entries).toEqual({ 'cart.add': 'Do koszyka' });
    expect(first.revision).toBe(7);
    expect(first.etag).toMatch(/^".+"$/);
    expect(second).toBe(first);
    expect(calls).toEqual(['pl']);
  });

  it('answers a disabled language with no entries and keeps nothing', async () => {
    const { deltas, calls } = cache({ xx: [message('cart.add', 'x')] });
    expect((await deltas.get('xx', null)).entries).toEqual({});
    expect(calls).toEqual([]);
  });

  it('an instance change drops every channel of the language; a channel change only that channel', async () => {
    const { deltas, calls } = cache({ pl: [] });
    await deltas.get('pl', null);
    await deltas.get('pl', CH_A);
    await deltas.get('pl', CH_B);
    await deltas.get('en', null);
    deltas.invalidate({ language: 'pl', salesChannelId: CH_A });
    await deltas.get('pl', CH_A);
    await deltas.get('pl', CH_B);
    expect(calls).toEqual(['pl', 'pl', 'pl', 'en', 'pl']);
    deltas.invalidate({ language: 'pl', salesChannelId: null });
    await deltas.get('pl', null);
    await deltas.get('pl', CH_B);
    await deltas.get('en', null);
    expect(calls).toEqual(['pl', 'pl', 'pl', 'en', 'pl', 'pl', 'pl']);
  });

  it('moves the ETag when the answer moves', async () => {
    const rows: Record<string, StorefrontOverrideRow[]> = { pl: [message('cart.add', 'A')] };
    const { deltas, bump } = cache(rows);
    const before = await deltas.get('pl', null);
    rows['pl'] = [message('cart.add', 'B')];
    bump();
    deltas.invalidate();
    const after = await deltas.get('pl', null);
    expect(after.etag).not.toBe(before.etag);
  });
});
