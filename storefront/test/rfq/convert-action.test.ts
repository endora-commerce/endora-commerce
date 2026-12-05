import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';
import { convertQuoteToOrder, type ConvertDeps } from '../../lib/quote-requests/convert-action';
import { QUOTE_REQUEST_ERRORS } from '../../lib/quote-requests/quote-request-errors';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/199-quote-request-parties/` T049 (FR-024, fallback B) — *Place order* on the buyer's quote:
 * a relative checkout path is localised as before; an absolute one is followed only rebuilt, on a
 * storefront the platform lists for the buyer, and never through the localiser; any other address
 * ends on the quote with a code, never with the raw value. The two channel refusals and the
 * head-office refusal are said as sentences.
 */

const RFQ = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CART = '11111111-2222-4333-8444-555555555555';
const SHOP = 'https://shop-eu.example.test';

class Redirected extends Error {
  constructor(readonly kind: 'locale' | 'plain', readonly target: string) {
    super(`${kind}:${target}`);
  }
}

function deps(answer: (() => Promise<{ checkoutUrl: unknown }>) | { checkoutUrl: unknown }, overrides: Partial<ConvertDeps> = {}) {
  const storefrontAddresses = vi.fn(async () => [SHOP, null] as (string | null)[]);
  return {
    convert: vi.fn(typeof answer === 'function' ? answer : async () => answer),
    storefrontAddresses,
    ownAddresses: [],
    allowHttp: false,
    localeRedirect: vi.fn(async (path: string): Promise<never> => {
      throw new Redirected('locale', path);
    }),
    redirect: vi.fn((url: string): never => {
      throw new Redirected('plain', url);
    }),
    ...overrides,
  } satisfies ConvertDeps;
}

async function run(d: ConvertDeps): Promise<Redirected> {
  try {
    await convertQuoteToOrder(RFQ, d);
  } catch (err) {
    if (err instanceof Redirected) return err;
    throw err;
  }
  throw new Error('no redirect');
}

function apiError(status: number, code: string, details?: Record<string, unknown>): StorefrontApiError {
  return new StorefrontApiError(status, code, `refused ${code}`, undefined, details);
}

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  logged.mockRestore();
});

describe('convertQuoteToOrder — where the buyer goes', () => {
  it('localises a relative checkout path as before, without reading the storefront list', async () => {
    const d = deps({ checkoutUrl: `/checkout?cartId=${CART}` });
    expect(await run(d)).toMatchObject({ kind: 'locale', target: `/checkout?cartId=${CART}` });
    expect(d.storefrontAddresses).not.toHaveBeenCalled();
  });

  it('follows an absolute checkout on a listed storefront, rebuilt, with a plain redirect', async () => {
    const d = deps({ checkoutUrl: `${SHOP}/pl/checkout?fromRfq=${RFQ}&cartId=${CART}` });
    expect(await run(d)).toMatchObject({ kind: 'plain', target: `${SHOP}/pl/checkout?cartId=${CART}&fromRfq=${RFQ}` });
    expect(d.localeRedirect).not.toHaveBeenCalled();
  });

  it.each([
    ['another origin', `https://evil.example/checkout?cartId=${CART}&fromRfq=${RFQ}`],
    ['an extra parameter', `${SHOP}/checkout?cartId=${CART}&fromRfq=${RFQ}&next=https://evil.example`],
    ['another quote (checkpoint B QA nit)', `${SHOP}/checkout?cartId=${CART}&fromRfq=bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee`],
    ['a non-string', 42],
  ])('ends on the quote with a code for %s, never at the raw value, and logs why', async (_label, raw) => {
    const d = deps({ checkoutUrl: raw });
    const end = await run(d);
    expect(end).toMatchObject({ kind: 'locale', target: `/quote-requests/${RFQ}?error=CHECKOUT_ADDRESS_REFUSED` });
    expect(d.redirect).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      '[quote-requests] refused the checkout address of a converted quote',
      expect.objectContaining({ rfqId: RFQ, checkoutUrl: raw }),
    );
  });

  it('fails closed when the storefront list cannot be read', async () => {
    const d = deps({ checkoutUrl: `${SHOP}/checkout?cartId=${CART}&fromRfq=${RFQ}` }, { storefrontAddresses: async () => null });
    expect(await run(d)).toMatchObject({ kind: 'locale', target: `/quote-requests/${RFQ}?error=CHECKOUT_ADDRESS_REFUSED` });
    const failing = deps({ checkoutUrl: `${SHOP}/checkout?cartId=${CART}&fromRfq=${RFQ}` }, {
      storefrontAddresses: async () => {
        throw new Error('network');
      },
    });
    expect(await run(failing)).toMatchObject({ kind: 'locale', target: `/quote-requests/${RFQ}?error=CHECKOUT_ADDRESS_REFUSED` });
  });

  it('takes this storefront\'s own configured address as allowed', async () => {
    const own = 'https://own.example.test';
    const d = deps({ checkoutUrl: `${own}/checkout?cartId=${CART}&fromRfq=${RFQ}` }, { storefrontAddresses: async () => [], ownAddresses: [own] });
    expect(await run(d)).toMatchObject({ kind: 'plain', target: `${own}/checkout?cartId=${CART}&fromRfq=${RFQ}` });
  });
});

describe('convertQuoteToOrder — refusals are said, as codes in the URL', () => {
  const sentence = (code: string): string => tForLocale('en-US')(QUOTE_REQUEST_ERRORS.errorKey(code)!);

  it.each([
    ['RFQ_CHANNEL_MISMATCH', apiError(409, 'RFQ_CHANNEL_MISMATCH', { salesChannelId: CART, salesChannelName: 'EU store' })],
    ['RFQ_CHANNEL_MISMATCH.unnamed', apiError(409, 'RFQ_CHANNEL_MISMATCH', { code: 'unnamed', salesChannelId: CART, salesChannelName: null })],
    ['RFQ_PARTY_CHANGE_NOT_ALLOWED.head_office_contact', apiError(409, 'RFQ_PARTY_CHANGE_NOT_ALLOWED', { code: 'head_office_contact' })],
  ])('%s', async (code, err) => {
    const end = await run(
      deps(async () => {
        throw err;
      }),
    );
    expect(end.target).toBe(`/quote-requests/${RFQ}?error=${code}`);
    expect(sentence(code)).not.toBe(sentence('CONVERT_FAILED'));
    expect(sentence(code)).not.toMatch(/RFQ_|head_office|EU store/);
  });

  it('reads another token of the party refusal as the convert failure, not as the head-office sentence', async () => {
    const end = await run(
      deps(async () => {
        throw apiError(409, 'RFQ_PARTY_CHANGE_NOT_ALLOWED', { code: 'status' });
      }),
    );
    expect(end.target).toBe(`/quote-requests/${RFQ}?error=CONVERT_FAILED`);
  });

  it('says that the basket is ready when its checkout address was refused, in both languages', () => {
    for (const locale of ['en-US', 'pl-PL']) {
      const text = tForLocale(locale)(QUOTE_REQUEST_ERRORS.errorKey('CHECKOUT_ADDRESS_REFUSED')!);
      expect(text.length).toBeGreaterThan(20);
    }
    expect(tForLocale('en-US')(QUOTE_REQUEST_ERRORS.errorKey('CHECKOUT_ADDRESS_REFUSED')!)).toMatch(/basket is ready/);
  });
});
