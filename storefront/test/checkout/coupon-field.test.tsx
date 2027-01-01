import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { COUPON_FORM_ID, CouponField, CouponScope } from '../../components/checkout/CouponField';

/**
 * Feature 036 (US3) — the checkout coupon control shows the applied discount (so the buyer sees
 * it before placing). Issue #1250 — its fields belong to the coupon's own form, and its result
 * has a status region from the first paint. What a refusal renders, and what the buttons send,
 * is `coupon-keeps-checkout-form.test.tsx`'s.
 */
const action = async () => ({ outcome: 'idle' as const, code: '', message: null });

function render(
  applied: Parameters<typeof CouponField>[0]['applied'],
  locale = 'en-US',
  promotion: Parameters<typeof CouponField>[0]['promotion'] = null,
): string {
  return renderToString(
    <CouponScope action={action}>
      <CouponField applied={applied} promotion={promotion} locale={locale} />
    </CouponScope>,
  );
}

describe('CouponField', () => {
  it('shows an Apply control and no discount when nothing is applied', () => {
    const html = render(null);
    expect(html).toContain('name="couponCode"');
    expect(html).toContain('Apply');
    expect(html).not.toContain('Remove');
    expect(html).toMatch(/<p id="couponCode-status" role="status"[^>]*><\/p>/);
    expect(html).not.toContain('role="alert"');
  });

  it('reflects the applied coupon and its discount', () => {
    const html = render({ code: 'CHECKOUT10', amount: 12.5, currency: 'PLN' });
    expect(html).toContain('CHECKOUT10');
    expect(html).toContain('−PLN\u00a012.50');
    expect(html).toContain('Remove');
  });

  it('writes the discount in the language of the page (#2387)', () => {
    const html = render({ code: 'CHECKOUT10', amount: 1234.5, currency: 'PLN' }, 'pl-PL');
    expect(html).toContain('−1234,50\u00a0zł');
    expect(html).not.toContain('PLN');
  });

  it('gives the promotions without a code a line with nothing to remove (#4015)', () => {
    const promotion = { amount: 8.79, currency: 'PLN' };
    const html = render(null, 'en-US', promotion);
    expect(html).toContain('Promotion — −PLN\u00a08.79');
    expect(html).not.toContain('applied — ');
    expect(html).not.toContain('Remove');
    expect(render(null, 'pl-PL', promotion)).toContain('Promocja — −8,79\u00a0zł');
  });

  it('ties the input and both buttons to the coupon form, rendered after the field', () => {
    const html = render({ code: 'CHECKOUT10', amount: 12.5, currency: 'PLN' });
    expect(html.match(new RegExp(`form="${COUPON_FORM_ID}"`, 'g'))).toHaveLength(3);
    expect(html.indexOf(`<form id="${COUPON_FORM_ID}"`)).toBeGreaterThan(
      html.indexOf('name="couponCode"'),
    );
  });
});
