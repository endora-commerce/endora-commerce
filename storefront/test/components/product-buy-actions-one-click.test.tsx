// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProductBuyActions, type ProductBuyActionsProps } from '../../components/ProductBuyActions';
import type { OneClickResult } from '../../lib/oneClickState';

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
