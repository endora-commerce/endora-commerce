// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrderTotalPreview } from '../../lib/api/orders';
import { CheckoutForm } from '../../components/checkout/CheckoutForm';
import { COUPON_FORM_ID, CouponScope, type CouponAction } from '../../components/checkout/CouponField';
import {
  CheckoutReview,
  type CheckoutPreview,
  type CheckoutPreviewAction,
  type InitialCheckoutPreview,
} from '../../components/checkout/CheckoutReview';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const readyTotals = (subtotal: number): OrderTotalPreview => ({
  subtotal,
  taxTotal: 0,
  deliveryTotal: 0,
  paymentSurcharge: 0,
  discountTotal: 0,
  total: subtotal,
  currency: 'PLN',
});

const lines = [
  {
    id: 'line-a', productId: 'product-a', quantity: 2,
    unitPrice: { amount: 10, currency: 'PLN' }, displayName: 'Widget Alpha',
  },
  {
    id: 'line-b', productId: 'product-b', quantity: 1,
    unitPrice: { amount: 5, currency: 'PLN' }, displayName: 'Widget Beta',
  },
];

function initial(result: CheckoutPreview, selected = true): InitialCheckoutPreview {
  return {
    selection: {
      deliveryMethodId: selected ? 'delivery-1' : '',
      paymentMethodId: selected ? 'payment-1' : '',
      payerOrganizationId: '',
      billingAddressId: '',
    },
    result,
  };
}

async function renderCheckout(input: {
  preview: CheckoutPreviewAction;
  firstPreview?: CheckoutPreview;
  firstSelection?: boolean;
  cartItems?: ReadonlyArray<(typeof lines)[number] & { unavailable?: boolean; unavailableReason?: 'out_of_stock' }>;
  cartSubtotal?: number;
  canTransact?: boolean;
  couponAction?: CouponAction;
  side?: 'net' | 'gross';
}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const placeOrder = vi.fn(async (_data: FormData) => undefined);
  await act(async () => {
    const checkout = (
      <CheckoutForm action={placeOrder}>
        <input type="hidden" name="deliveryMethodId" value="delivery-1" readOnly />
        <input type="hidden" name="paymentMethodId" value="payment-1" readOnly />
        <CheckoutReview
          action={input.preview}
          initial={initial(input.firstPreview ?? { kind: 'ready', totals: readyTotals(25) }, input.firstSelection ?? true)}
          cart={{
            items: input.cartItems ?? lines,
            subtotal: { amount: input.cartSubtotal ?? 25, currency: 'PLN' },
          }}
          locale="en-US"
          deliveryMethodCount={1}
          canTransact={input.canTransact ?? true}
          placeOrderKey="commerce.checkout.placeOrder"
          moderationMessage={null}
          quoteRequestsPresent
          creditLimit={null}
          {...(input.side === undefined ? {} : { side: input.side })}
        />
      </CheckoutForm>
    );
    root!.render(input.couponAction ? <CouponScope action={input.couponAction}>{checkout}</CouponScope> : checkout);
  });
  return { view: host, placeOrder };
}

describe('checkout review preview lines and submit gate', () => {
  it('shows each line amount from an order-currency ready preview', async () => {
    const { view } = await renderCheckout({ preview: vi.fn<CheckoutPreviewAction>() });
    const rows = [...view.querySelectorAll<HTMLTableRowElement>('.b2b-account__table tbody tr')].slice(0, 2);

    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Widget Alpha');
    expect(rows[0]?.textContent).toContain('2');
    expect(rows[0]?.cells).toHaveLength(3);
    expect(rows[0]?.cells[2]?.textContent).toContain('20.00');
    expect(rows[1]?.textContent).toContain('Widget Beta');
    expect(rows[1]?.textContent).toContain('5.00');
  });

  it('shows the line amounts gross, as the basket did, where the shop shows gross prices only (issue #3291)', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(),
      side: 'gross',
      firstPreview: { kind: 'ready', totals: { ...readyTotals(25), subtotalGross: 30.75, taxTotal: 5.75, total: 30.75 } },
      cartItems: lines.map((l) => ({ ...l, lineGross: { amount: l.quantity * l.unitPrice.amount * 1.23, currency: 'PLN' } })),
    });
    const cells = [...view.querySelectorAll<HTMLTableRowElement>('.b2b-account__table tbody tr')].slice(0, 2).map((r) => r.cells[2]?.textContent);
    expect(cells[0]).toMatch(/24\.60.* gross$/);
    expect(cells[1]).toMatch(/6\.15.* gross$/);
    expect([...view.querySelectorAll('th')].map((th) => th.textContent)).toContain('Products gross');
  });

  it('says that a line amount is net where gross prices are shown and the basket has no gross for it', async () => {
    const { view } = await renderCheckout({ preview: vi.fn<CheckoutPreviewAction>(), side: 'gross' });
    expect(view.querySelector<HTMLTableRowElement>('.b2b-account__table tbody tr')?.cells[2]?.textContent).toMatch(/20\.00.* net$/);
    act(() => root?.unmount());
    host?.remove();
    const plain = await renderCheckout({ preview: vi.fn<CheckoutPreviewAction>() });
    expect(plain.view.querySelector<HTMLTableRowElement>('.b2b-account__table tbody tr')?.cells[2]?.textContent).not.toContain('net');
  });

  it('keeps line amounts and the delivery, VAT and gross estimate visible with a discounted preview', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(),
      firstPreview: {
        kind: 'ready',
        totals: { ...readyTotals(25), discountTotal: 5, deliveryTotal: 3, paymentSurcharge: 1, taxTotal: 5.75, total: 29.75 },
      },
    });
    const [items, summary] = view.querySelectorAll<HTMLTableElement>('.b2b-account__table');
    expect([...items!.rows].map((row) => row.cells[2]?.textContent)).toEqual([
      expect.stringContaining('20.00'), expect.stringContaining('5.00'),
    ]);
    expect([...summary!.rows].map((row) => row.cells[0]?.textContent)).toEqual([
      'Products net', 'Discount', 'Delivery', 'Payment surcharge', 'VAT', 'Estimated total to pay',
    ]);
  });

  // Issue #904 — goods at two rates and a delivery at both
  // (`specs/pricing/worked-examples.md` §10.17).
  const taxed: OrderTotalPreview = {
    subtotal: 150, subtotalGross: 175.5, taxTotal: 27.74, deliveryTotal: 15.99, deliveryNet: 13.75,
    paymentSurcharge: 0, paymentSurchargeNet: 0, discountTotal: 0, total: 191.49, currency: 'PLN',
    vatRows: [
      { taxRate: 0.05, netTotal: 55.08, vatAmount: 2.75, grossTotal: 57.83 },
      { taxRate: 0.23, netTotal: 108.67, vatAmount: 24.99, grossTotal: 133.66 },
    ],
  };
  const taxedLines = [
    { ...lines[0]!, unitPrice: { amount: 50, currency: 'PLN' }, lineGross: { amount: 123, currency: 'PLN' } },
    { ...lines[1]!, unitPrice: { amount: 50, currency: 'PLN' }, lineGross: { amount: 52.5, currency: 'PLN' } },
  ];
  const figures = (table: HTMLTableElement | undefined): Array<[string, number]> =>
    [...table!.rows].map((row) => [row.cells[0]!.textContent!, Number(row.cells[row.cells.length - 1]!.textContent!.replace(/[^0-9.]/g, ''))]);

  it('for a buyer who sees net prices: net rows, the VAT per rate, the gross total, which they make', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(), firstPreview: { kind: 'ready', totals: taxed }, cartItems: taxedLines, cartSubtotal: 150,
    });
    const [items, summary] = view.querySelectorAll<HTMLTableElement>('.b2b-account__table');
    expect(figures(items).map(([, amount]) => amount)).toEqual([100, 50]);
    const rows = figures(summary);
    expect(rows).toEqual([
      ['Products net', 150], ['Delivery net', 13.75], ['VAT 5%', 2.75], ['VAT 23%', 24.99], ['Estimated total to pay', 191.49],
    ]);
    expect(rows.slice(0, -1).reduce((sum, [, amount]) => sum + amount, 0)).toBeCloseTo(191.49, 2);
  });

  it('for a buyer who sees gross prices: gross rows that make the total, and the VAT it includes', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(), firstPreview: { kind: 'ready', totals: taxed }, cartItems: taxedLines, cartSubtotal: 150,
      side: 'gross',
    });
    const [items, summary] = view.querySelectorAll<HTMLTableElement>('.b2b-account__table');
    expect(figures(items).map(([, amount]) => amount)).toEqual([123, 52.5]);
    expect(items!.textContent).not.toContain('net');
    expect(figures(summary)).toEqual([
      ['Products gross', 175.5], ['Delivery gross', 15.99], ['Estimated total to pay', 191.49],
      ['including VAT 5%', 2.75], ['including VAT 23%', 24.99],
    ]);
  });

  it('keeps the net line amounts, saying so, where the preview prices another VAT rate', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(), cartItems: taxedLines, cartSubtotal: 150, side: 'gross',
      firstPreview: { kind: 'ready', totals: { ...taxed, subtotalGross: 150, taxTotal: 0, deliveryNet: 15.99, total: 165.99, vatRows: [] } },
    });
    const items = view.querySelector<HTMLTableElement>('.b2b-account__table')!;
    expect(figures(items).map(([, amount]) => amount)).toEqual([100, 50]);
    expect(items.textContent).toContain('net');
  });

  it.each([
    ['foreign-currency line', [lines[0]!, { ...lines[1]!, unitPrice: { amount: 5, currency: 'EUR' } }], 25],
    ['stale line prices', lines, 30],
  ])('omits potentially misleading line amounts for %s', async (_case, cartItems, previewSubtotal) => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>() as CheckoutPreviewAction,
      firstPreview: { kind: 'ready', totals: readyTotals(previewSubtotal) },
      cartItems,
      cartSubtotal: 25,
    });
    const rows = [...view.querySelectorAll<HTMLTableRowElement>('.b2b-account__table tbody tr')].slice(0, 2);

    expect(rows[0]?.textContent).toContain('Widget Alpha');
    expect(rows[1]?.textContent).toContain('Widget Beta');
    expect(rows.every((row) => row.cells.length === 2)).toBe(true);
  });

  it.each([
    ['a preview timeout', () => Promise.reject(new Error('timeout'))],
    ['a preview server error', () => Promise.reject(new Error('503'))],
  ])('shows the unavailable notice and permits explicit form submission after %s', async (_case, rejectPreview) => {
    const preview = vi.fn<CheckoutPreviewAction>(rejectPreview);
    const { view, placeOrder } = await renderCheckout({ preview, firstPreview: { kind: 'idle' }, firstSelection: false });
    const button = view.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.textContent).toContain('You can still place the order');
    expect(button.disabled).toBe(false);
    const form = view.querySelector('form')!;
    await act(async () => {
      form.requestSubmit(button);
      await Promise.resolve();
    });
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['currency mismatch', { kind: 'currency-mismatch', detail: null } as const],
    ['product refusal', { kind: 'product-refusal', code: 'CART_PRODUCT_UNPRICED' } as const],
  ])('continues to block placement on %s', async (_case, result) => {
    const { view, placeOrder } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(),
      firstPreview: result,
    });
    const button = view.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const form = view.querySelector('form')!;
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { form.dispatchEvent(submit); });
    expect(submit.defaultPrevented).toBe(true);
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('keeps existing cart transaction blockers in force when preview is unavailable', async () => {
    const { view, placeOrder } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(async () => ({ kind: 'unavailable' })),
      firstPreview: { kind: 'unavailable' },
      canTransact: false,
    });
    const button = view.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.dataset.blocked).toBe('moderation');
    const form = view.querySelector('form')!;
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { form.dispatchEvent(submit); });
    expect(submit.defaultPrevented).toBe(true);
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('does not offer the order while the cart says a line is sold out, whatever the preview adds up', async () => {
    const { placeOrder } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(async () => ({ kind: 'ready', totals: readyTotals(25) })),
      cartItems: [lines[0]!, { ...lines[1]!, unavailable: true, unavailableReason: 'out_of_stock' }],
    });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(host!.textContent).toContain('Widget Beta — Out of stock. Remove this line to place the order.');
    expect(host!.textContent).not.toContain('Widget Alpha — ');
    expect(host!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it('disables placement while a coupon update is pending even if preview is unavailable', async () => {
    let resolveCoupon!: (result: Awaited<ReturnType<CouponAction>>) => void;
    const coupon = new Promise<Awaited<ReturnType<CouponAction>>>((resolve) => { resolveCoupon = resolve; });
    const { view, placeOrder } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(),
      firstPreview: { kind: 'unavailable' },
      couponAction: () => coupon,
    });
    const button = view.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.disabled).toBe(false);
    try {
      await act(async () => { view.querySelector<HTMLFormElement>(`#${COUPON_FORM_ID}`)!.requestSubmit(); });
      expect(button.disabled).toBe(true);
      await act(async () => { button.form!.requestSubmit(button); });
      expect(placeOrder).not.toHaveBeenCalled();
    } finally {
      await act(async () => { resolveCoupon({ outcome: 'rejected', code: 'COUPON', message: null }); });
    }
    expect(button.disabled).toBe(false);
  });
});
