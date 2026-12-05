import { describe, expect, it } from 'vitest';
import { checkoutTarget, storefrontOrigins, type CheckoutUrlPolicy } from '../../lib/quote-requests/checkout-url';

/**
 * `specs/199-quote-request-parties/` T049 (FR-024; checkpoint A security review) — the convert
 * reply's `checkoutUrl` is followed only as a path of this storefront or as a rebuilt checkout
 * address on an allowed storefront origin. Every rule of the review's recipe has a case here.
 */

const CART = '11111111-2222-4333-8444-555555555555';
const RFQ = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SHOP = 'https://shop-eu.example.test';
const PROD: CheckoutUrlPolicy = { allowedOrigins: [SHOP], allowHttp: false };
const DEV: CheckoutUrlPolicy = { allowedOrigins: [SHOP, 'http://localhost:3100'], allowHttp: true };
const good = (base = SHOP, path = '/checkout'): string => `${base}${path}?cartId=${CART}&fromRfq=${RFQ}`;

describe('checkoutTarget — relative', () => {
  it('keeps a path of this storefront as a path, to be localised as before', () => {
    expect(checkoutTarget(`/checkout?cartId=${CART}`, PROD)).toEqual({ kind: 'relative', path: `/checkout?cartId=${CART}` });
    expect(checkoutTarget('/cart', PROD)).toEqual({ kind: 'relative', path: '/cart' });
  });

  it.each(['//evil.example/checkout', '/\\evil.example/checkout', '/\\/evil.example'])('never reads %s as a path', (raw) => {
    expect(checkoutTarget(raw, PROD).kind).toBe('refused');
  });

  it.each(['/checkout\n', '/check\tout', '/\u0000checkout', '/checkout\u007f', '/checkout\u0085'])(
    'refuses control characters (%j)',
    (raw) => {
      expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'control_characters' });
    },
  );
});

describe('checkoutTarget — absolute', () => {
  it('follows a checkout on an allowed origin, rebuilt from its parts', () => {
    expect(checkoutTarget(good(), PROD)).toEqual({ kind: 'absolute', url: `${SHOP}/checkout?cartId=${CART}&fromRfq=${RFQ}` });
  });

  it('accepts a language-prefixed checkout path', () => {
    expect(checkoutTarget(good(SHOP, '/pl/checkout'), PROD)).toEqual({
      kind: 'absolute',
      url: `${SHOP}/pl/checkout?cartId=${CART}&fromRfq=${RFQ}`,
    });
    expect(checkoutTarget(good(SHOP, '/en-GB/checkout'), PROD).kind).toBe('absolute');
  });

  it('rebuilds the address in a fixed order, whatever order the reply used', () => {
    expect(checkoutTarget(`${SHOP}/checkout?fromRfq=${RFQ}&cartId=${CART}`, PROD)).toEqual({
      kind: 'absolute',
      url: `${SHOP}/checkout?cartId=${CART}&fromRfq=${RFQ}`,
    });
  });

  it.each([
    ['a number', 42],
    ['null', null],
    ['an object', { href: good() }],
    ['undefined', undefined],
  ])('refuses %s', (_label, raw) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'not_a_string' });
  });

  it.each([
    ['plain http outside development', good('http://shop-eu.example.test')],
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,<script>alert(1)</script>'],
    ['ftp:', `ftp://shop-eu.example.test/checkout?cartId=${CART}&fromRfq=${RFQ}`],
  ])('refuses %s', (_label, raw) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'scheme' });
  });

  it('accepts http only in development, and only on an allowed origin', () => {
    expect(checkoutTarget(good('http://localhost:3100'), DEV).kind).toBe('absolute');
    expect(checkoutTarget(good('http://localhost:3100'), PROD).kind).toBe('refused');
    expect(checkoutTarget(good('http://localhost:3999'), DEV)).toEqual({ kind: 'refused', reason: 'origin' });
  });

  it.each([`https://user@shop-eu.example.test/checkout`, `https://user:pass@shop-eu.example.test/checkout`])(
    'refuses userinfo (%s)',
    (base) => {
      expect(checkoutTarget(`${base}?cartId=${CART}&fromRfq=${RFQ}`, PROD)).toEqual({ kind: 'refused', reason: 'userinfo' });
    },
  );

  it.each([
    ['another host', good('https://evil.example')],
    ['a lookalike host', good('https://shop-eu.example.test.evil.example')],
    ['a suffix-sharing host', good('https://evilshop-eu.example.test')],
    ['a port mismatch', good('https://shop-eu.example.test:8443')],
  ])('refuses %s', (_label, raw) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'origin' });
  });

  it('refuses every absolute address when the allowlist is empty (fail closed)', () => {
    expect(checkoutTarget(good(), { allowedOrigins: [], allowHttp: false })).toEqual({ kind: 'refused', reason: 'origin' });
  });

  it.each([
    ['a trailing slash', '/checkout/'],
    ['another page', '/account'],
    ['a deeper path', '/checkout/pay'],
    ['an uppercase prefix', '/PL/checkout'],
    ['a malformed region', '/pl-pl/checkout'],
    ['a long prefix', '/pol/checkout'],
    ['a path behind the checkout', '/x/pl/checkout'],
  ])('refuses %s', (_label, path) => {
    expect(checkoutTarget(good(SHOP, path), PROD)).toEqual({ kind: 'refused', reason: 'path' });
  });

  it.each([
    ['no parameters', `${SHOP}/checkout`],
    ['one parameter', `${SHOP}/checkout?cartId=${CART}`],
    ['an extra parameter', `${good()}&next=https://evil.example`],
    ['a repeated parameter', `${good()}&cartId=${CART}`],
    ['a non-uuid cart', `${SHOP}/checkout?cartId=abc&fromRfq=${RFQ}`],
    ['a non-uuid quote', `${SHOP}/checkout?cartId=${CART}&fromRfq=../../x`],
    ['an empty value', `${SHOP}/checkout?cartId=&fromRfq=${RFQ}`],
  ])('refuses %s', (_label, raw) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'query' });
  });

  it.each([`${good()}#x`, `${good()}#`])('refuses a fragment, even an empty one (%s)', (raw) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason: 'fragment' });
  });

  it('refuses a backslash anywhere in an absolute address', () => {
    expect(checkoutTarget(`https:\\\\evil.example/checkout?cartId=${CART}&fromRfq=${RFQ}`, PROD).kind).toBe('refused');
    expect(checkoutTarget(`${SHOP}\\@evil.example/checkout?cartId=${CART}&fromRfq=${RFQ}`, PROD).kind).toBe('refused');
  });

  it('refuses what does not parse', () => {
    expect(checkoutTarget('checkout', PROD)).toEqual({ kind: 'refused', reason: 'unparsable' });
    expect(checkoutTarget('', PROD)).toEqual({ kind: 'refused', reason: 'unparsable' });
  });

  // Checkpoint B security nit: pinned. `new URL` trims surrounding spaces and lower-cases the
  // scheme; the address is rebuilt from its parts either way, so both are followed as the clean one.
  it('follows an address with surrounding spaces, rebuilt without them', () => {
    expect(checkoutTarget(`  ${good()} `, PROD)).toEqual({ kind: 'absolute', url: good() });
  });

  it('follows an upper-case HTTPS scheme, rebuilt in lower case', () => {
    expect(checkoutTarget(good().replace('https://', 'HTTPS://'), PROD)).toEqual({ kind: 'absolute', url: good() });
  });

  // Checkpoint B QA nit: the address names the quote being converted, not another one.
  it('refuses a fromRfq other than the quote converted, when the caller names it', () => {
    const OTHER = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(checkoutTarget(good(), { ...PROD, quoteRequestId: RFQ })).toEqual({ kind: 'absolute', url: good() });
    expect(checkoutTarget(good(), { ...PROD, quoteRequestId: RFQ.toUpperCase() })).toEqual({ kind: 'absolute', url: good() });
    expect(checkoutTarget(good(), { ...PROD, quoteRequestId: OTHER })).toEqual({ kind: 'refused', reason: 'quote' });
  });
});

describe('storefrontOrigins', () => {
  it('reduces each configured address to its origin and drops what may not be followed', () => {
    expect(
      storefrontOrigins(
        [
          'https://shop-eu.example.test/',
          'https://shop-eu.example.test/pl',
          'https://shop-pl.example.test:8443/x?y=1',
          'http://plain.example.test',
          'https://user:pw@creds.example.test',
          'not a url',
          '',
          null,
          undefined,
        ],
        false,
      ),
    ).toEqual(['https://shop-eu.example.test', 'https://shop-pl.example.test:8443']);
  });

  it('keeps http origins in development only', () => {
    expect(storefrontOrigins(['http://localhost:3100'], true)).toEqual(['http://localhost:3100']);
    expect(storefrontOrigins(['http://localhost:3100'], false)).toEqual([]);
  });
});
