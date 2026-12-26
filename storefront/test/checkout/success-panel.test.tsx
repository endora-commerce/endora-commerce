import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { OrderTransferDetails } from '@endora-commerce/contracts';
import { SuccessPanel } from '../../components/checkout/SuccessPanel';
import { TransferDetails } from '../../components/checkout/TransferDetails';

/**
 * Feature 036 (US1) — the checkout Success Page shows the customer-facing
 * business Order ID (never the database UUID) and a payment-method hint.
 */
describe('SuccessPanel', () => {
  const orderId = '11111111-2222-4333-8444-555555555555';

  it('shows the business Order ID as the order number (not the UUID as a label)', () => {
    const html = renderToString(
      <SuccessPanel businessId="ORD-1042-2026" orderId={orderId} paymentKind="pickup" locale="en-US" />,
    );
    // The business ID is the displayed order number.
    expect(html).toContain('Your order number is <strong>ORD-1042-2026</strong>');
    // The UUID never appears as visible text — only inside the details link href.
    expect(html).not.toContain(`>${orderId}<`);
    expect(html).toContain('your order is placed');
  });

  // Issue #3291 — the page promised a proforma that was never sent.
  it('mentions no proforma of its own accord', () => {
    const html = renderToString(
      <SuccessPanel businessId="ORD-7" orderId={orderId} paymentKind="bank_transfer" locale="en-US" />,
    );
    expect(html).not.toContain('proforma');
  });

  it('renders the Polish copy when locale is pl-PL (feature 036 T039)', () => {
    const html = renderToString(
      <SuccessPanel
        businessId="ORD-1042"
        orderId={orderId}
        paymentKind="bank_transfer"
        locale="pl-PL"
      />,
    );
    // R19C (T269, deliberately changed): the Polish copy carries its diacritics.
    expect(html).toContain('Dziękujemy');
    expect(html).toContain('Numer Twojego zamówienia');
    expect(html).not.toContain('Thank you');
  });

  it('links to the full order detail using the internal id', () => {
    const html = renderToString(
      <SuccessPanel businessId="ORD-7" orderId={orderId} paymentKind="pickup" locale="en-US" />,
    );
    expect(html).toContain(`/orders/${orderId}`);
  });
});

describe('TransferDetails (issue #3291)', () => {
  const show = (details: OrderTransferDetails, locale = 'en-US') =>
    renderToString(<TransferDetails details={details} total={123.5} currency="PLN" locale={locale} />).replaceAll('<!-- -->', '');
  const account = { kind: 'account', bankName: 'Example Bank', bankAccount: '00 1111 2222', swift: '', title: 'ORD-7' } as const;

  it('names the proforma when one is ready', () => {
    expect(show({ kind: 'proforma', number: 'PF 1/2026' })).toContain('proforma invoice PF 1/2026');
    expect(show({ kind: 'proforma', number: 'PF 1/2026' }, 'pl-PL')).toContain('faktury proforma PF 1/2026');
  });

  it('shows the account, the title and the amount, and no row for what the shop left empty', () => {
    const html = show(account);
    for (const text of ['00 1111 2222', 'Example Bank', 'ORD-7', '123.50']) expect(html).toContain(text);
    expect(html).not.toContain('SWIFT');
    expect(html).not.toContain('proforma');
    expect(show(account, 'pl-PL')).toContain('Tytuł przelewu');
  });

  it('says that the shop sends the details when it has filled in no account', () => {
    expect(show({ kind: 'sent_by_shop' })).toContain('The shop will send you the details');
    expect(show({ kind: 'sent_by_shop' }, 'pl-PL')).toContain('Dane do przelewu prześle sklep');
  });
});
