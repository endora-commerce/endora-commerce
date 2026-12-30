// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductBuyActions, type ProductBuyActionsProps } from '../../components/ProductBuyActions';
import { tForLocale } from '../../lib/i18n/messages';
import type { OneClickPurchase, OneClickResult, OneClickTotalAnswer } from '../../lib/oneClickState';

/**
 * Issue #3810 — the one-click button orders what the buy row shows: its quantity, unit and variant.
 * A quantity that cannot be ordered is said and shown corrected, never ordered in the same press.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PALLET = { id: 'u-pallet', name: 'Pallet', baseQuantity: 64, isDefault: false, minOrderUnits: 2 };
let orders: Array<Record<string, string>>;
let answer: () => Promise<OneClickResult>;
let container: HTMLDivElement;
let root: Root;

const buyRow = (props: Partial<ProductBuyActionsProps> = {}) => (
  <ProductBuyActions
    productId="p1"
    productSlug="p-1"
    productName="Product 1"
    showCart
    showQuote={false}
    locale="en-US"
    addToCartAction={() => ({ status: 'idle' })}
    addToCartLabel="Add to cart"
    oneClickLabel="Buy in one click"
    oneClickAction={async (_previous, data) => {
      orders.push(Object.fromEntries([...data.entries()].map(([key, value]) => [key, String(value)])));
      return await answer();
    }}
    {...props}
  />
);
const mount = (props?: Partial<ProductBuyActionsProps>) => act(() => root.render(buyRow(props)));
const field = () => container.querySelector<HTMLInputElement>('input[type="number"]')!;
const button = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Buy in one click')!;
const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;

function setValue(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
/** A press as a browser makes it: the field loses the focus first, except on a touch screen that keeps it. */
async function press(leavesField = true): Promise<void> {
  if (leavesField) act(() => { field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  await act(async () => { button().click(); });
}

beforeEach(() => {
  orders = [];
  answer = async () => ({ status: 'idle' });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('one-click button in the buy row (#3810)', () => {
  it('orders the quantity of the field, with the chosen variant', async () => {
    mount({ variantId: 'v1' });
    setValue(field(), '5');
    await press();
    expect(orders).toEqual([{ productId: 'p1', variantId: 'v1', quantity: '5' }]);
    expect(alert()).toBeNull();
  });

  it('orders units of the packaging unit the field counts', async () => {
    mount({ packagingUnits: [PALLET] });
    setValue(container.querySelector('select')!, PALLET.id);
    setValue(field(), '3');
    await press();
    expect(orders).toEqual([{ productId: 'p1', packagingUnitId: PALLET.id, quantity: '3' }]);
  });

  it.each([
    ['empty', '', '10'],
    ['below the minimum', '3', '10'],
    ['a fraction', '12.5', '12'],
    ['above the field’s maximum', '100000', '9999'],
  ])('orders nothing for a quantity that is %s, says what it was changed to, and orders that on the next press', async (_case, typed, shown) => {
    for (const leavesField of [true, false]) {
      orders = [];
      mount({ minOrderQuantity: 10 });
      setValue(field(), typed);
      await press(leavesField);
      expect(orders).toEqual([]);
      expect(field().value).toBe(shown);
      expect(alert()).toBe(
        `The quantity you entered cannot be ordered, so it was changed to ${Number(shown).toLocaleString('en-US')}. Check it and order again.`,
      );
      await press();
      expect(orders).toEqual([{ productId: 'p1', quantity: shown }]);
      expect(alert()).toBeNull();
    }
  });

  it('places one order on a double click, and can be pressed again after a refusal', async () => {
    let settle!: (result: OneClickResult) => void;
    answer = () => new Promise((resolve) => { settle = resolve; });
    mount();
    // The second click of a double click comes as an event of its own, before the order is answered.
    await act(async () => { button().click(); });
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); });
    expect(orders).toHaveLength(1);
    await act(async () => { settle({ status: 'error', message: 'Only 2 left in stock.' }); });
    expect(alert()).toBe('Only 2 left in stock.');
    expect(button().disabled).toBe(false);
  });

  it('cannot be pressed before the page’s scripts run, when the form holds no typed quantity', () => {
    const html = renderToString(buyRow());
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Buy in one click</);
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>(?:(?!<\/button>).)*Add to cart/);
  });

  it('shows the quantity also where one-click buying is the only action', () => {
    mount({ showCart: false });
    expect(field().value).toBe('1');
    expect(button()).toBeDefined();
  });
});

/** Issue #3892 — what the order costs is shown before the button is pressed, and sent with the order. */
describe('the total before a one-click order (#3892)', () => {
  const costs = (total: number, over = {}): OneClickTotalAnswer => ({
    total: { goods: total - 15, discount: 0, delivery: 15, paymentSurcharge: 0, total, currency: 'PLN', ...over },
  });
  let asked: Array<{ purchase: OneClickPurchase; reply: (answer: OneClickTotalAnswer) => Promise<void>; fail: () => Promise<void> }>;
  const totalAction = (purchase: OneClickPurchase) =>
    new Promise<OneClickTotalAnswer>((resolve, reject) => {
      asked.push({
        purchase,
        reply: (answer) => act(async () => { resolve(answer); }),
        fail: () => act(async () => { reject(new Error('offline')); }),
      });
    });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const status = () => container.querySelector('[role="status"]#one-click-total')!.textContent;
  const open = async (props: Partial<ProductBuyActionsProps> = {}) => {
    mount({ oneClickTotalAction: totalAction, oneClickNeedsTotal: true, ...props });
    await wait(0);
  };

  beforeEach(() => {
    asked = [];
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps a private customer’s button disabled until the total is shown, and sends the total with the order', async () => {
    await open({ variantId: 'v1', minOrderQuantity: 2 });
    expect(asked.map((a) => a.purchase)).toEqual([{ productId: 'p1', variantId: 'v1', packagingUnitId: undefined, quantity: 2 }]);
    expect(button().disabled).toBe(true);
    expect(button().getAttribute('aria-describedby')).toBe('one-click-total');
    expect(status()).toBe('Calculating the total of your order…');

    await asked[0]!.reply(costs(115.5, { goods: 103, discount: 5, paymentSurcharge: 2.5 }));
    expect([...container.querySelectorAll('dl > div')].map((row) => [...row.children].map((c) => c.textContent!.replace(/\s/g, ' ')))).toEqual([
      ['Products', 'PLN 103.00'], ['Discount', '-PLN 5.00'], ['Delivery', 'PLN 15.00'],
      ['Payment surcharge', 'PLN 2.50'], ['Total to pay, gross', 'PLN 115.50'],
    ]);
    await press();
    expect(orders).toEqual([{ productId: 'p1', variantId: 'v1', quantity: '2', expectedTotal: '115.50', expectedTotalCurrency: 'PLN' }]);
  });

  it('asks once when the quantity stops changing, and never shows the total of another quantity', async () => {
    await open();
    await asked[0]!.reply(costs(25));
    setValue(field(), '1');
    setValue(field(), '15');
    expect(status()).toBe('Calculating the total of your order…');
    expect(button().disabled).toBe(true);
    await wait(300);
    setValue(field(), '150');
    await wait(399);
    expect(asked).toHaveLength(1);
    await wait(1);
    expect(asked.map((a) => a.purchase.quantity)).toEqual([1, 150]);
    setValue(field(), '2');
    await asked[1]!.reply(costs(1515));
    expect(status()).not.toContain('1,515');
    await wait(400);
    await asked[2]!.reply(costs(35));
    expect(status()).toContain('35.00');
  });

  it('asks again for another unit', async () => {
    await open({ packagingUnits: [PALLET] });
    setValue(container.querySelector('select')!, PALLET.id);
    await wait(400);
    expect(asked.at(-1)!.purchase).toMatchObject({ packagingUnitId: PALLET.id, quantity: 2 });
  });

  it('says why there is no total, keeps a private customer’s button disabled, and asks again on request', async () => {
    await open();
    await asked[0]!.reply({ total: null, refusal: 'CART_PRODUCT_UNPRICED' });
    expect(status()).toBe(tForLocale('en-US')('commerce.error.CART_PRODUCT_UNPRICED'));
    expect(button().disabled).toBe(true);
    const again = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Calculate again')!;
    act(() => again().click());
    await wait(400);
    await asked[1]!.fail();
    expect(status()).toBe('We couldn’t calculate the total of this order.');
    act(() => again().click());
    await wait(400);
    await asked[2]!.reply(costs(25));
    expect(button().disabled).toBe(false);
  });

  it('leaves a company’s button working while the total loads or fails', async () => {
    await open({ oneClickNeedsTotal: false });
    expect(button().disabled).toBe(false);
    await press();
    expect(orders).toEqual([{ productId: 'p1', quantity: '1' }]);
    await asked[0]!.fail();
    expect(button().disabled).toBe(false);
  });

  it('shows the new total after an order was refused', async () => {
    answer = async () => ({ status: 'error', message: 'The order now costs 30.00 PLN.' });
    await open();
    await asked[0]!.reply(costs(25));
    await press();
    expect(alert()).toBe('The order now costs 30.00 PLN.');
    expect(button().disabled).toBe(true);
    await wait(400);
    await asked[1]!.reply(costs(30));
    expect(status()).toContain('30.00');
    await press();
    expect(orders.map((o) => o['expectedTotal'])).toEqual(['25.00', '30.00']);
  });
});
