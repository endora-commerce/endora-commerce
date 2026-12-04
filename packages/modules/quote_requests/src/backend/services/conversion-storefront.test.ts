import { describe, expect, it } from 'vitest';
import { channelMismatchError, conversionStorefrontOrigin, quoteChannelName } from './conversion-storefront.js';

/**
 * `specs/199-quote-request-parties/` checkpoint A, decision D1 — the storefront a cross-channel
 * conversion sends the buyer to is the quote channel's own `sales_channels.storefront_url`, and
 * only an origin the backend can vouch for: `https:` (`http:` outside production), no userinfo,
 * nothing after the host but one optional `/`. Anything else counts as no address.
 */
describe('conversionStorefrontOrigin (199 D1)', () => {
  const prod = { allowHttp: false };
  const dev = { allowHttp: true };

  it('answers the origin of an https address, with or without one trailing slash', () => {
    expect(conversionStorefrontOrigin('https://eur.example.test', prod)).toBe('https://eur.example.test');
    expect(conversionStorefrontOrigin(' https://eur.example.test/ ', prod)).toBe('https://eur.example.test');
    expect(conversionStorefrontOrigin('https://eur.example.test:8443', prod)).toBe('https://eur.example.test:8443');
  });

  it('allows http only outside production', () => {
    expect(conversionStorefrontOrigin('http://localhost:3000', dev)).toBe('http://localhost:3000');
    expect(conversionStorefrontOrigin('http://localhost:3000', prod)).toBeNull();
  });

  it.each([
    [null],
    [''],
    ['   '],
    ['javascript:alert(1)'],
    ['//evil.example'],
    ['https://u@evil.example'],
    ['https://u:p@evil.example'],
    ['https://eur.example.test/shop'],
    ['https://eur.example.test/?x=1'],
    ['https://eur.example.test/#top'],
    ['ftp://eur.example.test'],
    ['data:text/html,hi'],
    ['eur.example.test'],
  ])('treats %j as no address', (raw) => {
    expect(conversionStorefrontOrigin(raw, dev)).toBeNull();
  });
});

/**
 * Decision D3 — the refusal names the quote's store when it is known; with no name it says the
 * same without it (token `unnamed`), never an empty name.
 */
describe('channelMismatchError (199 D3)', () => {
  const CHANNEL = '00000000-0000-4000-8000-0000000000e2';

  it('names the store', () => {
    expect(channelMismatchError(CHANNEL, 'EUR store')).toMatchObject({
      statusCode: 409,
      code: 'RFQ_CHANNEL_MISMATCH',
      details: { salesChannelId: CHANNEL, salesChannelName: 'EUR store' },
    });
  });

  it('without a name, the unnamed variant', () => {
    expect(channelMismatchError(CHANNEL, null)).toMatchObject({
      statusCode: 409,
      code: 'RFQ_CHANNEL_MISMATCH',
      details: { code: 'unnamed', salesChannelId: CHANNEL, salesChannelName: null },
    });
    expect(channelMismatchError(CHANNEL, '  ').details).toMatchObject({ code: 'unnamed' });
  });
});

/**
 * FR-024 — the one name the refusal and the buyer's quote detail give the quote's store: its name
 * in the channel's default language, else its first one; blank or none is `null` (D3 `unnamed`).
 */
describe('quoteChannelName (199 FR-024)', () => {
  it('names the store in its default language, else its first name', () => {
    expect(quoteChannelName({ name: { en: 'EU store', pl: 'Sklep UE' }, defaultLanguage: 'pl' })).toBe('Sklep UE');
    expect(quoteChannelName({ name: { en: 'EU store' }, defaultLanguage: 'pl' })).toBe('EU store');
  });

  // Checkpoint B CR-6: channel names are per language, so the buyer reads the name in the
  // language the reply and its refusal sentence are answered in, falling back to the channel's
  // default language (never to English first).
  it('names the store in the request language, by exact tag or primary language, else the default', () => {
    const channel = { name: { en: 'EU store', pl: 'Sklep UE' }, defaultLanguage: 'en' };
    expect(quoteChannelName(channel, 'pl')).toBe('Sklep UE');
    expect(quoteChannelName(channel, 'pl-PL')).toBe('Sklep UE');
    expect(quoteChannelName({ name: { en: 'EU store', 'pl-PL': 'Sklep UE' }, defaultLanguage: 'en' }, 'pl')).toBe('Sklep UE');
    expect(quoteChannelName({ name: { en: 'EU store', pl: 'Sklep UE' }, defaultLanguage: 'pl' }, 'de')).toBe('Sklep UE');
    expect(quoteChannelName({ name: { en: 'EU store', pl: '  ' }, defaultLanguage: 'en' }, 'pl')).toBe('EU store');
    expect(quoteChannelName(channel, null)).toBe('EU store');
  });

  it('is null for no channel, no name or a blank one', () => {
    expect(quoteChannelName(null)).toBeNull();
    expect(quoteChannelName({ name: {}, defaultLanguage: 'en' })).toBeNull();
    expect(quoteChannelName({ name: { en: '   ' }, defaultLanguage: 'en' })).toBeNull();
  });
});
