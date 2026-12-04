import { describe, expect, it } from 'vitest';
import { checkoutTarget, type CheckoutUrlPolicy } from '../../lib/quote-requests/checkout-url';

/**
 * `specs/199-quote-request-parties/` T049 (FR-024, D1) — look-alike addresses the first recipe's
 * cases do not name: an allowed host with a suffix, another port, an encoded path, a trailing
 * slash. Each must fail closed; a differently-cased host is the same origin and is rebuilt.
 */

const CART = '11111111-2222-4333-8444-555555555555';
const RFQ = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SHOP = 'https://shop-eu.example.test';
const PROD: CheckoutUrlPolicy = { allowedOrigins: [SHOP], allowHttp: false };
const query = `?cartId=${CART}&fromRfq=${RFQ}`;

describe('checkoutTarget — look-alikes', () => {
  it.each([
    ['a host with a suffix', `https://shop-eu.example.test.evil.example/checkout${query}`, 'origin'],
    ['a host with a prefix', `https://evil-shop-eu.example.test/checkout${query}`, 'origin'],
    ['another port on the allowed host', `https://shop-eu.example.test:8443/checkout${query}`, 'origin'],
    ['a sub-domain of the allowed host', `https://a.shop-eu.example.test/checkout${query}`, 'origin'],
    ['an encoded checkout segment', `${SHOP}/%63heckout${query}`, 'path'],
    ['a trailing slash', `${SHOP}/checkout/${query}`, 'path'],
    ['a deeper path', `${SHOP}/pl/x/checkout${query}`, 'path'],
    ['a third query parameter', `${SHOP}/checkout${query}&next=https://evil.example`, 'query'],
    ['a repeated cartId', `${SHOP}/checkout${query}&cartId=${CART}`, 'query'],
    ['a cart id that is not a uuid', `${SHOP}/checkout?cartId=1&fromRfq=${RFQ}`, 'query'],
    ['a missing fromRfq', `${SHOP}/checkout?cartId=${CART}`, 'query'],
  ])('refuses %s', (_label, raw, reason) => {
    expect(checkoutTarget(raw, PROD)).toEqual({ kind: 'refused', reason });
  });

  it('reads a differently-cased host as the same origin and rebuilds it in the allowed form', () => {
    expect(checkoutTarget(`https://SHOP-EU.Example.Test/checkout${query}`, PROD)).toEqual({
      kind: 'absolute',
      url: `${SHOP}/checkout${query}`,
    });
  });

  it('drops a default port rather than reading it as another origin', () => {
    expect(checkoutTarget(`https://shop-eu.example.test:443/checkout${query}`, PROD).kind).toBe('absolute');
  });
});
