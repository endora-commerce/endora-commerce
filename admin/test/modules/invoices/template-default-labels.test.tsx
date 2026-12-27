import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { BlockRenderEnvironmentProvider } from '@endora-commerce/page-builder-core/contributions';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import invoicesPl from '../../../../packages/modules/invoices/i18n/pl.json';
import { invoicePuckConfig } from '../../../../packages/modules/invoices/src/admin/templates/invoice-puck-config';

/** Issue #2556 — a block dropped in the editor stores no label, so an invoice prints its own, in both languages. */
const LABELS: ReadonlyArray<readonly [block: string, props: readonly string[]]> = [
  ['invoices.InvoiceHeader', ['labelIssuedAt', 'labelSaleDate', 'labelPaymentDue', 'labelPaymentMethod', 'labelKsefNumber']],
  ['invoices.InvoiceParties', ['sellerLabel', 'buyerLabel']],
  ['invoices.InvoiceVatSummary', ['totalLabel']],
  ['invoices.InvoiceTotals', ['labelPaid', 'labelAmountDue', 'labelOverpayment', 'labelGross', 'labelInWords']],
  ['invoices.InvoiceFooter', ['text', 'textSecondary']],
];

it.each(LABELS)('a new %s stores no text of its own', (block, props) => {
  const defaults = invoicePuckConfig.components[block]!.defaultProps as Record<string, unknown>;
  for (const prop of props) expect(defaults[prop] ?? '', prop).toBe('');
});

it('an empty label shows what the PDF prints, and a typed one is kept', () => {
  const field = (invoicePuckConfig.components['invoices.InvoiceHeader']!.fields as Record<string, unknown>)['labelIssuedAt'] as {
    render: (props: Record<string, unknown>) => ReactElement;
  };
  const onChange = vi.fn();
  renderWithI18n(
    <BlockRenderEnvironmentProvider value={{ language: 'pl-PL', preview: true }}>{field.render({ value: '', onChange })}</BlockRenderEnvironmentProvider>,
    { invoices: invoicesPl as Record<string, string> },
    { language: 'pl' },
  );
  const input = screen.getByLabelText(invoicesPl['template.label.labelIssuedAt']) as HTMLInputElement;
  expect([input.value, input.placeholder]).toEqual(['', invoicesPl['pdf.label.issuedAt']]);
  fireEvent.change(input, { target: { value: 'Wystawiono' } });
  expect(onChange).toHaveBeenCalledWith('Wystawiono');
});
