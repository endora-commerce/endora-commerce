import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import enTexts from '../../../../packages/modules/document_templates/i18n/en.json';
import { BUNDLE, detail, invoiceConfig, typeDetail } from './fixtures';

/**
 * Issue #3443 — an invoice template stored by an earlier editor holds English
 * labels that print whatever the invoice's languages are. The editor says how
 * many, and one button clears exactly those.
 *
 * Puck draws in an iframe jsdom will not draw, so a stand-in takes the editor's
 * `setData` action the way Puck does: it hands over the canvas it holds, keeps
 * the previous one as a history step when the action asks for one, and reports
 * the result. The invoice blocks are the module's own.
 */
type SetData = { type: string; data: (previous: Data) => Data; recordHistory?: boolean };
type PuckProps = {
  data: Data;
  onChange?: (data: Data) => void;
  onAction?: (action: unknown, state: unknown) => void;
  overrides?: { headerActions?: () => ReactNode };
};
let puck: PuckProps | null = null;
let actions: SetData[] = [];
let history: Data[] = [];

function dispatch(action: SetData): void {
  actions.push(action);
  const previous = puck!.data;
  if (action.recordHistory) history.push(previous);
  puck!.onAction?.(action, { ui: { itemSelector: null } });
  puck!.onChange?.(action.data(previous));
}

function undo(): void {
  const previous = history.pop()!;
  puck!.onAction?.({ type: 'set' }, { ui: { itemSelector: null } });
  puck!.onChange?.(previous);
}

vi.mock('@endora-commerce/page-builder-core/editor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/page-builder-core/editor')>()),
  usePageBuilderPuck: (selector: (state: unknown) => unknown) => selector({ dispatch }),
  Puck: (props: PuckProps) => {
    puck = props;
    return <div data-testid="puck">{props.overrides?.headerActions?.()}</div>;
  },
}));

const api = {
  getTemplate: vi.fn(),
  getDocumentType: vi.fn(),
  getBuilderConfig: vi.fn(),
  listContentLanguages: vi.fn(),
  saveTemplateContent: vi.fn(),
  setDefaultTemplate: vi.fn(),
  clearDefaultTemplate: vi.fn(),
  previewDocument: vi.fn(),
};
vi.mock('../../../../packages/modules/document_templates/src/admin/api', () => api);

const { DocumentTemplateEditor } =
  await import('../../../../packages/modules/document_templates/src/admin/pages/DocumentTemplateEditor');
const { contributions: invoicesAdmin } = await import('../../../../packages/modules/invoices/src/admin/index');

const FOOTER =
  'Thank you for your business.\n{{var seller.legalName}} · Tax ID {{var seller.taxId}}';

/** The twelve texts a layout dropped block by block held, as issue #3443 lists them. */
const stored = () => [
  {
    type: 'invoices.InvoiceHeader',
    props: {
      id: 'h',
      labelIssuedAt: 'Issue date',
      labelSaleDate: 'Sale date',
      labelPaymentDue: 'Payment due',
      labelPaymentMethod: 'Payment method',
    },
  },
  {
    type: 'invoices.InvoiceParties',
    props: { id: 'p', sellerLabel: 'Seller', buyerLabel: 'Buyer' },
  },
  { type: 'invoices.InvoiceVatSummary', props: { id: 'v', totalLabel: 'Total' } },
  {
    type: 'invoices.InvoiceTotals',
    props: {
      id: 't',
      labelPaid: 'Paid',
      labelAmountDue: 'Amount due',
      labelGross: 'Total',
      labelInWords: 'In words',
    },
  },
  { type: 'invoices.InvoiceFooter', props: { id: 'f', text: FOOTER } },
];

function open(
  content: { type: string; props: Record<string, unknown> }[],
  permissions = ['*'],
): HTMLElement {
  api.getTemplate.mockResolvedValue(
    detail({
      documentType: 'invoices.invoice',
      languages: ['en-US'],
      content: {
        schemaVersion: 1,
        languages: { 'en-US': { root: { props: {} }, content } },
      } as never,
    }),
  );
  return renderWithSession(
    <MemoryRouter initialEntries={['/document-templates/00000000-0000-4000-8000-0000000000d1']}>
      <Routes>
        <Route path="/document-templates/:id" element={<DocumentTemplateEditor />} />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      contributions: [
        { moduleId: 'invoices', contributions: { blocks: invoicesAdmin.blocks ?? [] } },
      ],
      bundle: { ...BUNDLE, document_templates: { ...BUNDLE['document_templates'], ...enTexts } },
    },
  ).container;
}

const clearButton = () => screen.queryByRole('button', { name: 'Clear the English texts' });
const propsOf = (id: string): Record<string, unknown> =>
  puck!.data.content.find((node) => node.props.id === id)!.props as Record<string, unknown>;

describe('the English texts an earlier editor filled in (issue #3443)', () => {
  beforeEach(() => {
    puck = null;
    actions = [];
    history = [];
    for (const fn of Object.values(api)) fn.mockReset();
    api.getDocumentType.mockResolvedValue(
      typeDetail({
        code: 'invoices.invoice',
        moduleId: 'invoices',
        labelKey: 'documentTypes.invoice.label',
        languages: ['en-US'],
      }),
    );
    api.getBuilderConfig.mockResolvedValue(invoiceConfig());
    api.listContentLanguages.mockResolvedValue(['en-US']);
  });

  it('says how many there are, and clears them on the canvas as one step, storing nothing', async () => {
    const container = open(stored());
    expect(
      await screen.findByText(/^12 texts in this template always print in English\./),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
    fireEvent.click(clearButton()!);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: 'setData', recordHistory: true });
    expect(propsOf('h')).toMatchObject({
      labelIssuedAt: '',
      labelSaleDate: '',
      labelPaymentDue: '',
      labelPaymentMethod: '',
    });
    expect(propsOf('p')).toMatchObject({ sellerLabel: '', buyerLabel: '' });
    expect(propsOf('v')).toMatchObject({ totalLabel: '' });
    expect(propsOf('t')).toMatchObject({
      labelPaid: '',
      labelAmountDue: '',
      labelGross: '',
      labelInWords: '',
    });
    expect(propsOf('f')).toMatchObject({ text: '' });
    expect(clearButton()).toBeNull();
    const result = screen
      .getByText(/^12 texts cleared\. Save the template/)
      .closest('[role="status"]');
    expect(result).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(result));
    expect(screen.getByTestId('unsaved-changes-hint').textContent).not.toBe('');
    expect(api.saveTemplateContent).not.toHaveBeenCalled();
  });

  it('one undo brings every text back, and the notice with it', async () => {
    open(stored());
    await waitFor(() => expect(clearButton()).not.toBeNull());
    const before = puck!.data;
    fireEvent.click(clearButton()!);
    act(() => undo());
    expect(puck!.data).toEqual(before);
    expect(screen.getByText(/^12 texts in this template/)).toBeTruthy();
    expect(screen.getByTestId('unsaved-changes-hint').textContent).toBe('');
  });

  it('counts and clears a text only in its own field, and leaves every other one alone', async () => {
    open([
      {
        type: 'invoices.InvoiceTotals',
        props: {
          id: 't',
          labelPaid: 'Total',
          labelAmountDue: 'Amount due',
          labelGross: 'total',
          labelInWords: 'Słownie',
        },
      },
      { type: 'invoices.InvoiceNotes', props: { id: 'n', text: 'Paid' } },
      { type: 'invoices.InvoiceFooter', props: { id: 'f', text: `${FOOTER}\nBank: 12` } },
    ]);
    expect(
      await screen.findByText(/^1 text in this template always prints in English\./),
    ).toBeTruthy();
    fireEvent.click(clearButton()!);
    expect(propsOf('t')).toMatchObject({
      labelPaid: 'Total',
      labelAmountDue: '',
      labelGross: 'total',
      labelInWords: 'Słownie',
    });
    expect(propsOf('n')).toMatchObject({ text: 'Paid' });
    expect(propsOf('f')).toMatchObject({ text: `${FOOTER}\nBank: 12` });
  });

  it('the result goes away once the template is saved', async () => {
    api.saveTemplateContent.mockResolvedValue({ version: 4, languages: ['en-US'] });
    open(stored());
    await waitFor(() => expect(clearButton()).not.toBeNull());
    fireEvent.click(clearButton()!);
    fireEvent.click(screen.getByRole('button', { name: enTexts['editor.save'] }));
    await waitFor(() => expect(screen.queryByText(/texts cleared/)).toBeNull());
    expect(api.saveTemplateContent.mock.calls[0]?.[2]).toEqual(puck!.data);
  });

  it('shows nothing for a template without them, nor to someone who cannot change it', async () => {
    const first = open([
      { type: 'invoices.InvoiceTotals', props: { id: 't', labelPaid: '', labelGross: 'Razem' } },
    ]);
    await waitFor(() => expect(puck).not.toBeNull());
    expect(first.textContent).not.toContain('print in English');
    puck = null;
    const second = open(stored(), ['document_templates:read']);
    await waitFor(() => expect(puck).not.toBeNull());
    expect(second.textContent).not.toContain('print in English');
    expect(clearButton()).toBeNull();
  });
});
