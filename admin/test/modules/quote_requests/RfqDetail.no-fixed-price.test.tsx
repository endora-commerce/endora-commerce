import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/202-product-visibility-rules/` T086 (FR-043, Q3, US3-3, OQ-12) — the "no fixed price"
 * marker on the quote detail screen.
 *
 * The admin quote line carries `noFixedPrice: true` for a restricted administrator whatever its
 * agreed price (the product fact); the screen applies Q3: the marker shows only while the line
 * has no agreed price above 0 — the stored one on Overview; under Modify the stored one too until the
 * operator edits the field, then the typed one (the field opens with the customer's desired price
 * when nothing is agreed, and that is not an agreed price).
 * The product picker of a Modify line is asked for the marker too, and a product picked there
 * carries its flag to the line. The marker never changes whether the quote can be shared.
 *
 * The bundles are the shipped ones. The product picker is a stub that records its props and
 * picks what the case says: the picker's own rendering of the marker is
 * `admin/test/kit/kit-pickers.test.tsx`'s.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

const picker = vi.hoisted(() => ({
  props: [] as Array<Record<string, unknown>>,
  /** What the stub's button picks. */
  next: null as null | Record<string, unknown>,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    CustomFieldValuesPanel: () => null,
    ProductPicker: (props: Record<string, unknown>): ReactNode => {
      picker.props.push(props);
      return (
        <button
          type="button"
          aria-label={`pick ${String(props['value'])}`}
          onClick={(): void => {
            const next = picker.next;
            if (!next) return;
            (props['onChange'] as (id: string) => void)(String(next['id']));
            (props['onPickProduct'] as ((item: unknown) => void) | undefined)?.(next);
          }}
        />
      );
    },
  };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

type Language = 'en' | 'pl';
function bundle(module: string, language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE = { en: bundle('_i18n', 'en'), pl: bundle('_i18n', 'pl') };
const QUOTE = { en: bundle('quote_requests', 'en'), pl: bundle('quote_requests', 'pl') };
const core = (key: string, language: Language = 'en'): string => {
  const value = CORE[language][key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};

/** The owner's fixed wording (FR-043, N7). */
const MARKER = { en: 'no fixed price', pl: 'brak ustalonej ceny' } as const;

const RFQ_ID = '00000000-0000-4000-8000-0000000000r1';

interface LineSpec {
  id: string;
  name: string;
  agreed: number | null;
  marked: boolean;
}

/** Unpriced and marked; priced at 0 and marked; priced above 0 and marked; unpriced, not marked. */
const LINES: LineSpec[] = [
  { id: '00000000-0000-4000-8000-0000000000l1', name: 'Unpriced zero widget', agreed: null, marked: true },
  { id: '00000000-0000-4000-8000-0000000000l2', name: 'Free zero widget', agreed: 0, marked: true },
  { id: '00000000-0000-4000-8000-0000000000l3', name: 'Agreed zero widget', agreed: 12.5, marked: true },
  { id: '00000000-0000-4000-8000-0000000000l4', name: 'Plain widget', agreed: null, marked: false },
];

function rfqPayload(lines: LineSpec[] = LINES): Record<string, unknown> {
  return {
    id: RFQ_ID,
    businessId: 'RFQ-0193',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    salesChannelId: '00000000-0000-4000-8000-0000000000d1',
    organization: null,
    customer: { id: '00000000-0000-4000-8000-0000000000c1', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
    createdByAdminUserId: '00000000-0000-4000-8000-0000000000u1',
    assignedAdminUserId: null,
    status: 'Created from admin',
    awaitingCustomerRevisionAcceptance: true,
    currentRevisionNumber: 1,
    headerNote: null,
    cancellationReason: null,
    customFieldValues: {},
    items: lines.map((line, index) => ({
      id: line.id,
      productId: `00000000-0000-4000-8000-00000000p00${index}`,
      productName: line.name,
      productSlug: null,
      variantId: null,
      variantLabel: null,
      quantity: 1,
      desiredUnitPrice: null,
      agreedUnitPrice: line.agreed,
      lineNote: null,
      lineCurrency: 'PLN',
      discountPercent: null,
      referencePrice: null,
      customerProposedUnitPrice: null,
      ...(line.marked ? { noFixedPrice: true } : {}),
    })),
    events: [],
    submittedAt: null,
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: null,
    convertedOrderId: null,
    sharedWithCustomer: false,
    sharedAt: null,
    shareValidityDays: 30,
    taxRate: 0,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    version: 7,
  };
}

function serve(payload: Record<string, unknown>): void {
  getSpy.mockImplementation((url: string) =>
    url === `/api/v1/admin/quote-requests/${RFQ_ID}` ? Promise.resolve({ data: payload }) : Promise.resolve({ data: [] }),
  );
}

function renderDetail(language: Language = 'en'): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['rfqs:handle'] }),
        presence: modulePresence({ present: ['quote_requests'] }),
        contributions: [],
      },
    ),
    { core: CORE[language], quote_requests: QUOTE[language] },
    { language },
  );
}

/** The Overview table row of the line named `name`. */
function overviewRow(name: string): HTMLElement {
  const row = screen.getByText(name, { selector: 'strong' }).closest('tr');
  if (!row) throw new Error(`no overview row for ${name}`);
  return row as HTMLElement;
}

async function openModify(language: Language = 'en'): Promise<void> {
  await userEvent.click(await screen.findByRole('tab', { name: new RegExp(core('rfq.detail.tabs.modify', language)) }));
  await screen.findAllByRole('spinbutton', { name: core('rfq.detail.modify.agreedUnitPrice', language) });
}

const modifyLine = (name: string): HTMLElement => screen.getByRole('group', { name });
const agreedInput = (line: HTMLElement): HTMLInputElement =>
  within(line).getByRole('spinbutton', { name: core('rfq.detail.modify.agreedUnitPrice') }) as HTMLInputElement;

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  postSpy.mockResolvedValue({ data: [] });
  picker.props = [];
  picker.next = null;
});

describe('RfqDetail — the "no fixed price" marker on Overview (FR-043, Q3)', () => {
  it('marks a stored line with no agreed price above 0, and no other line', async () => {
    serve(rfqPayload());
    renderDetail();
    await screen.findByText('Unpriced zero widget', { selector: 'strong' });

    expect(within(overviewRow('Unpriced zero widget')).getByText(MARKER.en)).toBeInTheDocument();
    expect(within(overviewRow('Free zero widget')).getByText(MARKER.en)).toBeInTheDocument();
    expect(within(overviewRow('Agreed zero widget')).queryByText(MARKER.en)).toBeNull();
    expect(within(overviewRow('Plain widget')).queryByText(MARKER.en)).toBeNull();
    // With the product, not in the agreed price's cell: another element than the unpriced dash.
    const marker = within(overviewRow('Unpriced zero widget')).getByText(MARKER.en);
    expect(marker.closest('td')).toBe(screen.getByText('Unpriced zero widget', { selector: 'strong' }).closest('td'));
  });

  it('says it in Polish to a Polish admin', async () => {
    serve(rfqPayload());
    renderDetail('pl');
    await screen.findByText('Unpriced zero widget', { selector: 'strong' });
    expect(within(overviewRow('Unpriced zero widget')).getByText(MARKER.pl)).toBeInTheDocument();
  });

  it('never decides the share: the action is enabled alike with and without the marker', async () => {
    serve(rfqPayload(LINES.map((line) => ({ ...line, marked: false }))));
    const first = renderDetail();
    const unmarked = (await screen.findByRole('button', { name: QUOTE.en['share.action']! })) as HTMLButtonElement;
    const without = { disabled: unmarked.disabled, description: unmarked.getAttribute('aria-describedby') };
    first.unmount();

    serve(rfqPayload());
    renderDetail();
    const marked = (await screen.findByRole('button', { name: QUOTE.en['share.action']! })) as HTMLButtonElement;
    expect(screen.getAllByText(MARKER.en).length).toBeGreaterThan(0);
    expect({ disabled: marked.disabled, description: marked.getAttribute('aria-describedby') }).toEqual(without);
  });
});

describe('RfqDetail — the "no fixed price" marker under Modify (FR-043, Q3)', () => {
  it('asks the line picker for the marker', async () => {
    serve(rfqPayload());
    renderDetail();
    await openModify();
    expect(picker.props.length).toBeGreaterThan(0);
    expect(picker.props.every((props) => props['showNoFixedPriceMarker'] === true)).toBe(true);
  });

  it('shows it while the field holds no price above 0, and hides it once one is typed', async () => {
    serve(rfqPayload());
    renderDetail();
    await openModify();

    const line = modifyLine('Unpriced zero widget');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
    expect(within(modifyLine('Free zero widget')).getByText(MARKER.en)).toBeInTheDocument();
    expect(within(modifyLine('Agreed zero widget')).queryByText(MARKER.en)).toBeNull();
    expect(within(modifyLine('Plain widget')).queryByText(MARKER.en)).toBeNull();

    await userEvent.type(agreedInput(line), '0');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
    await userEvent.clear(agreedInput(line));
    await userEvent.type(agreedInput(line), '0.01');
    expect(within(line).queryByText(MARKER.en)).toBeNull();
    await userEvent.clear(agreedInput(line));
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
  });

  it('a product picked on a line brings its own flag: marked in, unmarked out', async () => {
    serve(rfqPayload());
    renderDetail();
    await openModify();

    picker.next = { id: 'p-new-marked', sku: 'NEW-1', slug: 'new', name: 'New zero widget', status: 'active', type: 'simple', noFixedPrice: true };
    await userEvent.click(within(modifyLine('Plain widget')).getByRole('button', { name: /^pick / }));
    // A switched line is named by its position; it carries the picked product's marker.
    const switched = screen.getAllByRole('group').find((group) => within(group).queryByRole('button', { name: 'pick p-new-marked' }));
    expect(switched).toBeDefined();
    expect(within(switched!).getByText(MARKER.en)).toBeInTheDocument();

    picker.next = { id: 'p-new-plain', sku: 'NEW-2', slug: 'new-2', name: 'New plain widget', status: 'active', type: 'simple' };
    await userEvent.click(within(modifyLine('Unpriced zero widget')).getByRole('button', { name: /^pick / }));
    const replaced = screen.getAllByRole('group').find((group) => within(group).queryByRole('button', { name: 'pick p-new-plain' }));
    expect(replaced).toBeDefined();
    await waitFor(() => expect(within(replaced!).queryByText(MARKER.en)).toBeNull());
  });

  /** A marked line with no agreed price whose customer proposed 9.99 (quantity 2, so it can be split). */
  function proposedPayload(): Record<string, unknown> {
    const payload = rfqPayload([LINES[0]!]);
    const item = (payload['items'] as Array<Record<string, unknown>>)[0]!;
    item['desiredUnitPrice'] = 9.99;
    item['quantity'] = 2;
    return payload;
  }

  it('a customer proposal in the field is not an agreed price: the marker shows on Overview and on Modify', async () => {
    serve(proposedPayload());
    renderDetail();
    await screen.findByText('Unpriced zero widget', { selector: 'strong' });
    expect(within(overviewRow('Unpriced zero widget')).getByText(MARKER.en)).toBeInTheDocument();
    await openModify();
    const line = modifyLine('Unpriced zero widget');
    expect(agreedInput(line).value).toBe('9.99');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
    // Edited down to 0 it stays; a price above 0 typed by the operator hides it.
    await userEvent.clear(agreedInput(line));
    await userEvent.type(agreedInput(line), '0');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
  });

  it('typing a price above 0 hides it, and typing back the opening value shows it again', async () => {
    serve(proposedPayload());
    renderDetail();
    await openModify();
    const line = modifyLine('Unpriced zero widget');
    await userEvent.clear(agreedInput(line));
    await userEvent.type(agreedInput(line), '12');
    expect(within(line).queryByText(MARKER.en)).toBeNull();
    await userEvent.clear(agreedInput(line));
    await userEvent.type(agreedInput(line), '9.99');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
  });

  it('a stored agreed price above 0 hides it until the operator edits it down to 0', async () => {
    serve(rfqPayload());
    renderDetail();
    await openModify();
    const line = modifyLine('Agreed zero widget');
    expect(within(line).queryByText(MARKER.en)).toBeNull();
    await userEvent.clear(agreedInput(line));
    await userEvent.type(agreedInput(line), '0');
    expect(within(line).getByText(MARKER.en)).toBeInTheDocument();
  });

  it('a line split off an unedited proposed line keeps the marker, as the line it came from', async () => {
    serve(proposedPayload());
    renderDetail();
    await openModify();
    await userEvent.click(screen.getByRole('button', { name: 'Split line: Unpriced zero widget' }));
    const dialog = await screen.findByRole('dialog', { name: 'Split line: Unpriced zero widget' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Split line' }));
    const halves = await screen.findAllByRole('group', { name: 'Unpriced zero widget' });
    expect(halves).toHaveLength(2);
    for (const half of halves) {
      expect(agreedInput(half).value).toBe('9.99');
      expect(within(half).getByText(MARKER.en)).toBeInTheDocument();
    }
  });
});
