import { describe, expect, it } from 'vitest';
import { CART_ERRORS } from '../../lib/commerce-errors';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #943 — a basket seeded from a quote may hold more different products than a basket that
 * is filled by hand can reach (a quote of 800 lines), and from then on every new product is
 * refused `422 CART_LINE_CAP_EXCEEDED`. The sentence the buyer reads says what is still possible:
 * place the order, then add the product to the next basket; the quantities already in the basket
 * can still be changed. It carries no figure: a code travels, never a number.
 */
describe('CART_LINE_CAP_EXCEEDED on the commerce pages', () => {
  it('is a code the cart names', () => {
    expect(CART_ERRORS.errorKey('CART_LINE_CAP_EXCEEDED')).toBe('commerce.error.CART_LINE_CAP_EXCEEDED');
  });

  it.each([
    [
      'en-US',
      'This cart already holds as many different products as it can, so no new product can be added. Place the order first, then add the product to your next cart. You can still change the quantities already in it.',
    ],
    [
      'pl-PL',
      'Ten koszyk zawiera już tyle różnych produktów, ile może pomieścić, więc nie można dodać nowego produktu. Najpierw złóż zamówienie, a potem dodaj produkt do następnego koszyka. Ilości produktów, które już są w koszyku, nadal można zmieniać.',
    ],
  ])('says what the buyer can do, in %s', (locale, sentence) => {
    expect(tForLocale(locale)('commerce.error.CART_LINE_CAP_EXCEEDED' as never)).toBe(sentence);
  });
});
