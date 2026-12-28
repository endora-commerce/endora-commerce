import type { ComponentType } from 'react';
import { expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SavedListView } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import own from '../../../../packages/modules/quote_requests/i18n/en.json';
import { api } from './rfq-list-api';

/**
 * The quote request list rendered against a stubbed API, for the list's filter and column tests:
 * the shipped English bundles, a platform admin, the list request answered with {@link ListApi.rows}
 * and the saved views with {@link ListApi.views}.
 *
 * A test file mocks the kit's `lib` barrel with `mockKitLib` (`rfq-list-api.ts`), then imports
 * `RfqList` and passes it to {@link renderRfqList}.
 */

export const CORE = core as Record<string, string>;
export const OWN = own as Record<string, string>;
export const LIST = '/api/v1/admin/quote-requests?';
export const VIEWS_ENDPOINT = '/api/v1/admin/quote-requests/list-views';

export function row(n: number, rest: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    businessId: `RFQ-${n}`,
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    organizationName: 'Acme',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    customerDisplayName: 'Buyer',
    status: 'Pending',
    awaitingCustomerRevisionAcceptance: false,
    lineCount: 1,
    currency: 'PLN',
    submittedAt: null,
    expiresAt: null,
    updatedAt: `2026-11-${String(n).padStart(2, '0')}T12:00:00Z`,
    version: 1,
    ...rest,
  };
}

export function view(id: string, name: string, rest: Partial<SavedListView> = {}): SavedListView {
  return {
    id,
    name,
    shared: false,
    ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
    ownedByCaller: true,
    canModify: true,
    filters: {},
    ...rest,
  };
}

export interface ListApi {
  rows: Record<string, unknown>[];
  views: SavedListView[];
  /** The total the list request answers; more than a page of rows offers a second page. */
  total?: number;
}

/** Resets the API and answers the list and the saved views; a saved view is answered as created. */
export function stubListApi({ rows, views, total = rows.length }: ListApi): void {
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith(VIEWS_ENDPOINT)) return { data: views };
    if (path.startsWith(LIST)) {
      const page = Number(new URLSearchParams(path.slice(LIST.length)).get('page') ?? '1');
      return { data: rows, pagination: { page, pageSize: 20, total } };
    }
    return { data: [] };
  });
  api.post.mockImplementation(async (_path: string, body: Record<string, unknown>) => ({
    data: view('55555555-5555-4555-8555-555555555555', String(body['name'])),
  }));
}

/** Renders the list at `path` and waits for its first row and its saved views. */
export async function renderRfqList(
  list: ComponentType,
  { path = '/quote-requests', firstRow, firstView }: { path?: string; firstRow: string; firstView: string },
): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  const List = list;
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <List />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }) },
    ),
    { core: CORE, quote_requests: OWN },
  );
  await screen.findByText(`#${firstRow}`);
  await screen.findByRole('option', { name: firstView });
  return user;
}

export function lastListRequest(): URLSearchParams {
  const paths = api.get.mock.calls
    .map(([path]) => path)
    .filter((path): path is string => typeof path === 'string' && path.startsWith(LIST));
  const last = paths[paths.length - 1];
  if (last === undefined) throw new Error('no list request');
  return new URLSearchParams(last.slice(LIST.length));
}

export function savedViewsSelect(): HTMLSelectElement {
  return screen.getByRole('combobox', { name: CORE['savedViews.label']! }) as HTMLSelectElement;
}

/** Saves the current view under `name` and answers the body the list posted. */
export async function saveViewAs(user: ReturnType<typeof userEvent.setup>, name: string): Promise<Record<string, unknown>> {
  await user.click(screen.getByRole('button', { name: CORE['savedViews.save']! }));
  const dialog = await screen.findByRole('dialog', { name: CORE['savedViews.saveDialog.title']! });
  await user.type(within(dialog).getByLabelText(CORE['common.field.name']!), `${name}{Enter}`);
  await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
  return api.post.mock.calls.find(([path]) => path === VIEWS_ENDPOINT)?.[1] as Record<string, unknown>;
}

/** The accessible name of an applied filter's chip. */
export function chipName(label: string): string {
  return CORE['common.listToolbar.removeFilter']!.replace('{label}', label);
}

/** The table row of the request with this number. */
export function rowOf(number: string): HTMLElement {
  const tableRow = screen.getAllByRole('link', { name: `#${number}` })[0]?.closest('tr');
  if (!tableRow) throw new Error(`no row for ${number}`);
  return tableRow;
}
