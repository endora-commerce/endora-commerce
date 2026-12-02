import { describe, expect, it } from 'vitest';
import { channelMismatchError, conversionStorefrontOrigin } from './conversion-storefront.js';

/**
 * `specs/194-quote-request-parties/` checkpoint A, decision D1 — the storefront a cross-channel
 * conversion sends the buyer to is the quote channel's own `sales_channels.storefront_url`, and
 * only an origin the backend can vouch for: `https:` (`http:` outside production), no userinfo,
 * nothing after the host but one optional `/`. Anything else counts as no address.
 */
describe('conversionStorefrontOrigin (194 D1)', () => {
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
describe('channelMismatchError (194 D3)', () => {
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
