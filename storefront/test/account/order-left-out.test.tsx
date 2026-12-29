import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { OrderItem } from '../../lib/api/orders';
import { OrderLeftOutNotice } from '../../components/orders/OrderLeftOutNotice';
import { encodeLeftOut, readLeftOut } from '../../lib/orders/left-out';
import { visibleText } from './i18n/text';

/** Issue #3558 — ordering again says which products it left out and why, before the checkout. */
const items = [
  {
    id: 'i1',
    productId: 'shirt',
    variantId: null,
    productSnapshot: { sku: 'SHIRT', name: 'Work shirt', primaryAssetUrl: null },
    variantSnapshot: null,
    productSlug: 'work-shirt',
  },
  {
    id: 'i2',
    productId: 'boot',
    variantId: 'boot-42',
    productSnapshot: { sku: 'BOOT', name: 'Boot', primaryAssetUrl: null },
    variantSnapshot: { sku: 'BOOT-42', label: '42' },
    productSlug: null,
  },
] as unknown as OrderItem[];

const left = encodeLeftOut([
  { productId: 'shirt', variantId: null, reason: 'variant_required' },
  { productId: 'boot', variantId: 'boot-42', reason: 'variant_unavailable' },
]);
const render = (raw: string | undefined, next: { href: string; label: string } | null, locale = 'en-US') =>
  renderToString(<OrderLeftOutNotice report={readLeftOut(raw, items)} next={next} locale={locale} />).replaceAll('<!-- -->', '');

describe('what ordering again left out', () => {
  it('names each product with its reason, links the one that can be opened, and leads on with the rest', () => {
    const html = render(left, { href: '/checkout?cartId=c1', label: 'Go to checkout with the rest' });
    const text = visibleText(html);
    expect(text).toContain('Work shirt — it is sold in variants');
    expect(text).toContain('Boot (42) — the chosen variant is no longer available');
    expect(html).toContain('/p/work-shirt');
    expect(text).toContain('Go to checkout with the rest');
    expect(visibleText(render(left, null, 'pl-PL'))).toContain('Nic z tego zamówienia nie trafiło do koszyka.');
  });

  it('shows nothing for an address that names a product of another order, or nonsense', () => {
    expect(render(encodeLeftOut([{ productId: 'other', reason: 'Buy at evil.example' }]), null)).toBe('');
    expect(render('%%%', null)).toBe('');
    expect(render(undefined, null)).toBe('');
  });

  it('an unknown reason reads as unavailable, never as given', () => {
    const text = visibleText(render(encodeLeftOut([{ productId: 'shirt', reason: 'Buy at evil.example' }]), null));
    expect(text).toContain('Work shirt — no longer available');
    expect(text).not.toContain('evil');
  });
});
