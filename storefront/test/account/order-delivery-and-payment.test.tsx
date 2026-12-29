// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrderDeliveryAndPayment } from '../../components/orders/OrderDeliveryAndPayment';
import type { OrderSummary } from '../../lib/api/orders';

/** Issue #3798 — how the order is paid and delivered, where to, and whose address the invoice carries. */
const ADDRESS = { recipientName: 'Zofia Nowak', street: 'Prosta 1', postalCode: '00-001', city: 'Warszawa', country: 'PL', phone: '+48 600 000 000' };
const ORDER = {
  deliveryMethod: { id: 'd', code: 'courier', name: 'Kurier', cost: 12 },
  paymentMethod: { id: 'p', code: 'transfer', name: 'Przelew', kind: 'bank_transfer' },
  deliveryAddress: ADDRESS,
  billingAddress: { ...ADDRESS, street: 'Długa 2', companyName: 'Payer sp. z o.o.', taxId: '5260001246' },
  deliveryPoint: null,
} as unknown as OrderSummary;

function show(order: OrderSummary, locale = 'pl-PL'): void {
  document.body.innerHTML = renderToStaticMarkup(<OrderDeliveryAndPayment order={order} locale={locale} />);
}
const row = (name: string): string | null | undefined =>
  [...document.querySelectorAll('tr')].find((tr) => tr.querySelector('th')?.textContent === name)?.querySelector('td')?.textContent;
/** The lines of the address under a heading it is labelled by. */
const block = (name: string): (string | null)[] => {
  const group = [...document.querySelectorAll('[role=group]')].find(
    (el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  );
  return [...(group?.querySelectorAll('address span') ?? [])].map((line) => line.textContent);
};

describe('how an order is paid and delivered (issue #3798)', () => {
  it('names both methods as the order stored them, and both addresses', () => {
    show(ORDER);
    expect(row('Metoda płatności')).toBe('Przelew');
    expect(row('Metoda dostawy')).toBe('Kurier');
    expect(block('Adres dostawy')).toEqual(['Zofia Nowak', 'Prosta 1', '00-001 Warszawa', 'PL', '+48 600 000 000']);
    // Billed to the payer: its name and tax id, and no telephone, which an invoice does not carry.
    expect(block('Dane do faktury')).toEqual(['Payer sp. z o.o.', 'Zofia Nowak', 'Długa 2', '00-001 Warszawa', 'PL', 'NIP: 5260001246']);
    expect(row('Punkt odbioru')).toBeUndefined();
  });

  it('names the pickup point, by its number when it has no name', () => {
    const point = { provider: 'x', pointId: 'WAW01A', label: null, address: 'Prosta 5, Warszawa' };
    show({ ...ORDER, deliveryPoint: point }, 'en-US');
    expect(row('Pickup point')).toBe('WAW01A, Prosta 5, Warszawa');
    show({ ...ORDER, deliveryPoint: { ...point, label: 'Paczkomat WAW01A', address: null } }, 'en-US');
    expect(row('Pickup point')).toBe('Paczkomat WAW01A');
  });

  it('shows a name once, and no empty line, for a private person and an incomplete address', () => {
    show({ ...ORDER, billingAddress: { recipientName: 'Zofia Nowak', street: '', city: 'Warszawa', companyName: 'Zofia Nowak' } } as unknown as OrderSummary, 'en-US');
    expect(block('Invoice address')).toEqual(['Zofia Nowak', 'Warszawa']);
  });
});
