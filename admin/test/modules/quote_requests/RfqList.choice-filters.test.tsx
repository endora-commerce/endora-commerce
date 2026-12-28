import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import {
  CORE,
  OWN,
  chipName,
  lastListRequest,
  renderRfqList,
  row,
  saveViewAs,
  savedViewsSelect,
  stubListApi,
  view,
} from './rfq-list-fixtures';

/**
 * The list's two one-choice filters, each `''` for both values: sharing
 * (`specs/192-quote-request-draft-share/`, FR-009; behind *More filters*) and the origin
 * (`source`, beside the status filter). Each is sent from the first page, shown as a removable
 * chip, read from the address, emptied by *Clear filters*, stored in a saved view and restored by
 * one — and a view without it, or with a value the list does not know, clears it.
 */

vi.mock('@endora-commerce/admin-kit/lib', async (importOriginal) =>
  (await import('./rfq-list-api')).mockKitLib(await importOriginal<object>()),
);

installOffsetParentShim();

const { RfqList } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqList');

type User = ReturnType<typeof userEvent.setup>;

interface ChoiceFilter {
  param: 'sharing' | 'source';
  labelKey: string;
  allKey: string;
  /** Each value and the key of its label, in option order. */
  values: readonly (readonly [string, string])[];
  /** Behind *More filters*, so the panel is opened before the control is read. */
  folded: boolean;
}

const FILTERS: readonly ChoiceFilter[] = [
  {
    param: 'sharing',
    labelKey: 'list.sharing.label',
    allKey: 'list.sharing.all',
    values: [
      ['unshared', 'list.sharing.unshared'],
      ['shared', 'list.sharing.shared'],
    ],
    folded: true,
  },
  {
    param: 'source',
    labelKey: 'list.source.label',
    allKey: 'list.source.all',
    values: [
      ['admin', 'list.source.admin'],
      ['customer', 'list.source.customer'],
    ],
    folded: false,
  },
];

const SHARING_VIEW = view('11111111-1111-4111-8111-111111111111', 'Unshared', { filters: { scope: 'all', sharing: 'unshared' } });
const SOURCE_VIEW = view('22222222-2222-4222-8222-222222222222', 'Created by us', { filters: { scope: 'all', source: 'admin' } });
const PLAIN_VIEW = view('33333333-3333-4333-8333-333333333333', 'Plain', { filters: { scope: 'all' } });
const ODD_VIEW = view('44444444-4444-4444-8444-444444444444', 'Odd', {
  filters: { scope: 'all', sharing: 'hidden', source: 'crm_opportunity' },
});
const VIEW_WITH: Record<ChoiceFilter['param'], typeof SHARING_VIEW> = { sharing: SHARING_VIEW, source: SOURCE_VIEW };

beforeEach(() => {
  // More than a page, so the list can be on its second page when a filter changes.
  stubListApi({ rows: [row(3), row(2), row(1)], views: [SHARING_VIEW, SOURCE_VIEW, PLAIN_VIEW, ODD_VIEW], total: 60 });
});

const renderList = (path?: string): Promise<User> =>
  renderRfqList(RfqList, { ...(path ? { path } : {}), firstRow: 'RFQ-3', firstView: SHARING_VIEW.name });

describe.each(FILTERS)('RfqList — the $param filter', (filter) => {
  const label = OWN[filter.labelKey]!;
  const [first, firstKey] = filter.values[0]!;
  const [second] = filter.values[1]!;

  async function control(user: User): Promise<HTMLSelectElement> {
    const shown = screen.queryByRole('combobox', { name: label });
    if (shown !== null) return shown as HTMLSelectElement;
    expect(filter.folded).toBe(true);
    await user.click(screen.getByRole('button', { name: new RegExp(`^${CORE['common.listToolbar.moreFilters']!}`) }));
    return screen.getByRole('combobox', { name: label }) as HTMLSelectElement;
  }

  it('offers both values, and asks for both by default', async () => {
    const user = await renderList();
    expect(within(await control(user)).getAllByRole('option').map((o) => o.textContent)).toEqual([
      OWN[filter.allKey],
      ...filter.values.map(([, key]) => OWN[key]),
    ]);
    expect(lastListRequest().has(filter.param)).toBe(false);
  });

  it('sends the chosen value from the first page, as a chip that removes it', async () => {
    const user = await renderList();
    await user.click(screen.getByRole('button', { name: CORE['common.pagination.next']! }));
    await waitFor(() => expect(lastListRequest().get('page')).toBe('2'));

    await user.selectOptions(await control(user), first);
    await waitFor(() => expect(lastListRequest().get(filter.param)).toBe(first));
    expect(lastListRequest().get('page')).toBe('1');

    await user.click(screen.getByRole('button', { name: chipName(`${label}: ${OWN[firstKey]}`) }));
    await waitFor(() => expect(lastListRequest().has(filter.param)).toBe(false));
    expect((await control(user)).value).toBe('');
  });

  it('reads the value from the address', async () => {
    const user = await renderList(`/quote-requests?${filter.param}=${second}`);
    expect((await control(user)).value).toBe(second);
    expect(lastListRequest().get(filter.param)).toBe(second);
  });

  it('ignores a value the list does not know in the address', async () => {
    const user = await renderList(`/quote-requests?${filter.param}=everything`);
    expect((await control(user)).value).toBe('');
    expect(lastListRequest().has(filter.param)).toBe(false);
  });

  it('Clear filters empties it', async () => {
    const user = await renderList();
    await user.selectOptions(await control(user), first);
    await waitFor(() => expect(lastListRequest().get(filter.param)).toBe(first));

    await user.click(screen.getAllByRole('button', { name: CORE['common.listToolbar.clearAll']! })[0]!);
    await waitFor(() => expect(lastListRequest().has(filter.param)).toBe(false));
    expect((await control(user)).value).toBe('');
  });

  it('is stored in a saved view', async () => {
    const user = await renderList();
    await user.selectOptions(await control(user), first);

    const body = await saveViewAs(user, 'Mine');
    expect(body['filters']).toMatchObject({ [filter.param]: first });
  });

  it('is restored by a saved view, and cleared by one that has none or one the list does not know', async () => {
    const user = await renderList();
    const withIt = VIEW_WITH[filter.param];
    const saved = withIt.filters[filter.param];

    await user.selectOptions(savedViewsSelect(), withIt.id);
    await waitFor(() => expect(lastListRequest().get(filter.param)).toBe(saved));
    expect((await control(user)).value).toBe(saved);

    await user.selectOptions(savedViewsSelect(), PLAIN_VIEW.id);
    await waitFor(() => expect(lastListRequest().has(filter.param)).toBe(false));
    expect((await control(user)).value).toBe('');

    await user.selectOptions(savedViewsSelect(), withIt.id);
    await waitFor(() => expect(lastListRequest().get(filter.param)).toBe(saved));
    await user.selectOptions(savedViewsSelect(), ODD_VIEW.id);
    await waitFor(() => expect(lastListRequest().has(filter.param)).toBe(false));
  });
});
