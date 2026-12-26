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
  cartItems?: typeof lines;
  cartSubtotal?: number;
  canTransact?: boolean;
  couponAction?: CouponAction;
  linesGross?: boolean;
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
          moderationMessage={null}
          quoteRequestsPresent
          creditLimit={null}
          {...(input.linesGross === undefined ? {} : { linesGross: input.linesGross })}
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
      linesGross: true,
      cartItems: lines.map((l) => ({ ...l, lineGross: { amount: l.quantity * l.unitPrice.amount * 1.23, currency: 'PLN' } })),
    });
    const cells = [...view.querySelectorAll<HTMLTableRowElement>('.b2b-account__table tbody tr')].slice(0, 2).map((r) => r.cells[2]?.textContent);
    expect(cells[0]).toMatch(/24\.60.* gross$/);
    expect(cells[1]).toMatch(/6\.15.* gross$/);
    // The sums below stay net, so the first of them says so.
    expect([...view.querySelectorAll('th')].map((th) => th.textContent)).toContain('Net subtotal');
  });

  it('says that a line amount is net where gross prices are shown and the basket has no gross for it', async () => {
    const { view } = await renderCheckout({ preview: vi.fn<CheckoutPreviewAction>(), linesGross: true });
    expect(view.querySelector<HTMLTableRowElement>('.b2b-account__table tbody tr')?.cells[2]?.textContent).toMatch(/20\.00.* net$/);
    act(() => root?.unmount());
    host?.remove();
    const plain = await renderCheckout({ preview: vi.fn<CheckoutPreviewAction>() });
    expect(plain.view.querySelector<HTMLTableRowElement>('.b2b-account__table tbody tr')?.cells[2]?.textContent).not.toContain('net');
  });

  it('shows no negative net total for a gross discount above the net', async () => {
    const { view } = await renderCheckout({
      preview: vi.fn<CheckoutPreviewAction>(),
      firstPreview: { kind: 'ready', totals: { ...readyTotals(25), discountTotal: 30.75, taxTotal: 5.75, total: 0 } },
    });
    const net = [...view.querySelectorAll('th')].find((th) => th.textContent === 'Net total')?.closest('tr');
    expect(net?.textContent).toMatch(/0\.00/);
    expect(net?.textContent).not.toMatch(/[−-]/);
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
    expect([...summary!.rows].slice(-3).map((row) => [row.cells[0]?.textContent, row.cells[1]?.textContent])).toEqual([
      [expect.stringMatching(/delivery/i), expect.stringContaining('4.00')],
      [expect.stringMatching(/VAT/i), expect.stringContaining('5.75')],
      [expect.stringMatching(/estimated/i), expect.stringContaining('29.75')],
    ]);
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
