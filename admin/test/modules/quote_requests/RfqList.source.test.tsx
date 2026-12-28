import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { setMobileViewport } from '../../setup';
import { CORE, OWN, renderRfqList, row, rowOf, savedViewsSelect, stubListApi, view } from './rfq-list-fixtures';

/**
 * The quote request list keeps who made a quote apart from where it stands: the Status column
 * shows one status, and the Origin column — on a phone's card too — says whether an operator
 * created the quote or the customer asked for it. A view saved before the column existed keeps
 * its own columns. The origin filter is table-driven with the sharing filter in
 * `RfqList.choice-filters.test.tsx`.
 */

vi.mock('@endora-commerce/admin-kit/lib', async (importOriginal) =>
  (await import('./rfq-list-api')).mockKitLib(await importOriginal<object>()),
);

installOffsetParentShim();

const { RfqList } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqList');

const ROWS = [
  // What QA saw as two badges: an operator's shared quote awaiting the customer.
  row(3, { status: 'Created from admin', awaitingCustomerRevisionAcceptance: true, sharedWithCustomer: true, source: 'admin' }),
  row(2, { status: 'Pending', sharedWithCustomer: true, source: 'customer' }),
  // A reply without the key (one that predates it) names no origin.
  row(1, { status: 'Approved', sharedWithCustomer: true }),
];

const PLAIN_VIEW = view('22222222-2222-4222-8222-222222222222', 'Plain', { filters: { scope: 'all' } });
/** Saved before the Origin column existed: its columns name no `source`. */
const OLD_COLUMNS_VIEW = view('44444444-4444-4444-8444-444444444444', 'Old columns', {
  filters: { scope: 'all' },
  visibleColumns: ['rfq', 'status', 'total'],
});

beforeEach(() => {
  stubListApi({ rows: ROWS, views: [PLAIN_VIEW, OLD_COLUMNS_VIEW] });
});

afterEach(() => {
  setMobileViewport(false);
});

const renderList = () => renderRfqList(RfqList, { firstRow: 'RFQ-3', firstView: PLAIN_VIEW.name });

function headers(): string[] {
  return within(screen.getByRole('table'))
    .getAllByRole('columnheader')
    .map((header) => header.textContent?.trim() ?? '');
}

/** The text of a row's cell under the given column header. */
function cellText(number: string, header: string): string {
  const column = headers().indexOf(header);
  if (column < 0) throw new Error(`no column ${header}`);
  return within(rowOf(number)).getAllByRole('cell')[column]?.textContent?.trim() ?? '';
}

describe('RfqList — one status, and the origin in a column of its own', () => {
  it('shows one status per row and names each origin in its own column', async () => {
    await renderList();
    const status = CORE['rfq.list.column.status']!;
    const origin = OWN['list.column.source']!;

    expect(cellText('RFQ-3', status)).toBe(CORE['rfq.list.badge.awaitingCustomer']);
    expect(cellText('RFQ-3', origin)).toBe(OWN['list.source.admin']);
    expect(cellText('RFQ-2', status)).toBe(CORE['rfq.status.pending']);
    expect(cellText('RFQ-2', origin)).toBe(OWN['list.source.customer']);
    expect(cellText('RFQ-1', status)).toBe(CORE['rfq.status.approved']);
    expect(cellText('RFQ-1', origin)).toBe('—');
  });

  it('names the origin on a phone, where each request is a card', async () => {
    setMobileViewport(true);
    await renderList();
    const line = (value: string): HTMLElement[] =>
      screen.getAllByText((_, element) => element?.tagName === 'DIV' && element.textContent === `${OWN['list.column.source']}: ${value}`);

    expect(screen.queryByRole('columnheader')).toBeNull();
    expect(line(OWN['list.source.admin']!)).toHaveLength(1);
    expect(line(OWN['list.source.customer']!)).toHaveLength(1);
  });

  it('loads a view saved before the Origin column with the columns it was saved with', async () => {
    const user = await renderList();
    expect(headers()).toContain(OWN['list.column.source']);

    await user.selectOptions(savedViewsSelect(), OLD_COLUMNS_VIEW.id);

    await waitFor(() => expect(headers()).not.toContain(OWN['list.column.source']));
    expect(headers().slice(0, 3)).toEqual([
      CORE['rfq.list.column.rfq'],
      CORE['rfq.list.column.status'],
      CORE['rfq.list.column.total'],
    ]);
  });
});
