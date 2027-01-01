import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { FailurePanel } from '../../components/checkout/FailurePanel';

/**
 * Feature 036 (US4) — the Failure Page shows a reason-appropriate message, a
 * "Try again" button back to checkout, and reassures the buyer the cart is kept.
 */
describe('FailurePanel', () => {
  it('shows the specific reason and a retry link to checkout', () => {
    const html = renderToString(<FailurePanel reason="Insufficient stock for product X." locale="en-US" />);
    expect(html).toContain('Insufficient stock for product X.');
    expect(html).toContain('Try again');
    expect(html).toContain('href="/checkout"');
    expect(html).toContain('cart is unchanged');
  });

  it.each([['en-US', 'Your order is already placed', 'View your orders'], ['pl-PL', 'Twoje zamówienie jest już złożone', 'Zobacz swoje zamówienia']])(
    'leads to the orders, not back to checkout, when the cart was already ordered (%s)',
    (locale, title, link) => {
      const html = renderToString(<FailurePanel alreadyOrdered reason="Already placed." locale={locale} />);
      expect(html).toContain(title);
      expect(html).toContain('Already placed.');
      expect(html).toContain(link);
      expect(html).toMatch(/href="[^"]*\/orders"/);
      expect(html).not.toMatch(/href="[^"]*\/(checkout|cart)"/);
    },
  );

  it.each([
    ['en-US', 'Nothing was charged and no order was created.', 'cart is unchanged'],
    ['pl-PL', 'Nic nie zostało pobrane, a zamówienie nie powstało.', 'bez zmian'],
  ])('does not say the cart is unchanged after a refusal that changed it (%s)', (locale, said, notSaid) => {
    const html = renderToString(<FailurePanel cartChanged reason="The coupon came off." locale={locale} />);
    expect(html).toContain(said);
    expect(html).not.toContain(notSaid);
  });

  it.each([
    ['en-US', 'Change the cart', 'Try again'],
    ['pl-PL', 'Zmień koszyk', 'Spróbuj ponownie'],
  ])('names the lines the shop has too few of and leads to the cart (%s)', (locale, button, notOffered) => {
    const html = renderToString(
      <FailurePanel
        reason="A product is not available in the quantity ordered."
        stockLines={[{ id: 'line-1', name: 'T-shirt (Colour: Red)', reason: 'Out of stock.' }]}
        locale={locale}
      />,
    );
    expect(html).toContain('T-shirt (Colour: Red)');
    expect(html).toContain('Out of stock.');
    expect(html).toContain(button);
    expect(html).toMatch(/href="[^"]*\/cart"/);
    expect(html).not.toContain(notOffered);
    expect(html).not.toMatch(/href="[^"]*\/checkout"/);
  });

  it('falls back to a generic message when no reason is given', () => {
    const html = renderToString(<FailurePanel reason={null} locale="en-US" />);
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Try again');
  });
});
