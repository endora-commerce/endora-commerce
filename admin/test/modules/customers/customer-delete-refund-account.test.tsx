import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #905 — `returns`' note in the dialog that deletes a customer: when a refund is still owed, its
 * bank account number is kept until 30 days after the payout. When the note cannot be read, or is not
 * back when the operator confirms, the dialog behaves as it does for the newsletter's question beside
 * it (`customer-delete-newsletter.test.tsx`).
 */

const getSpy = vi.fn();
const deleteSpy = vi.fn();
const writes: string[] = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: (...args: unknown[]) => {
        writes.push(`DELETE ${String(args[0])}`);
        return deleteSpy(...args);
      },
    },
  };
});

vi.mock('../../../../packages/modules/customers/src/admin/panels/HistoryPanels', () => ({
  OrdersPanel: () => null,
  QuoteRequestsPanel: () => null,
  CartsPanel: () => null,
}));

const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');
const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const returns = await import('../../../../packages/modules/returns/src/admin/index');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = (language: 'en' | 'pl'): Record<string, Record<string, string>> => ({
  customers: read(`../packages/modules/customers/i18n/${language}.json`),
  returns: read(`../packages/modules/returns/i18n/${language}.json`),
  core: read(`../packages/modules/_i18n/i18n/${language}.json`),
});
const core = bundle('en')['core']!;
const rt = bundle('en')['returns']!;
const cu = bundle('en')['customers']!;

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const CUSTOMER_URL = `/api/v1/admin/customers/${CUSTOMER_ID}`;
const KEPT_URL = `/api/v1/admin/returns/customer-accounts/${CUSTOMER_ID}/refund-accounts-kept`;

let deleted: boolean;
let kept: () => Promise<unknown>;

const keptReads = (): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path === KEPT_URL);

beforeEach(() => {
  deleted = false;
  writes.length = 0;
  getSpy.mockReset();
  deleteSpy.mockReset().mockImplementation(() => {
    deleted = true;
    return Promise.resolve({ data: {} });
  });
  kept = () => Promise.resolve({ data: { count: 1 } });
  getSpy.mockImplementation((path: string) => {
    if (path === CUSTOMER_URL) {
      return Promise.resolve({
        data: {
          id: CUSTOMER_ID, email: 'ewa@test.com', firstName: 'Ewa', lastName: 'Nowak', organizationId: null,
          organizationName: null, customerGroupId: null, customerGroupName: null, blocked: false, deleted,
          createdAt: '2026-01-01T00:00:00.000Z', lastLoginAt: null, block: null,
          deletion: deleted ? { deletedAt: '2026-12-24T00:00:00.000Z', anonymizedAt: null } : null,
          customFieldValues: {},
        },
      });
    }
    if (path.startsWith('/api/v1/admin/custom-fields/definitions')) return Promise.resolve({ data: [] });
    if (path === KEPT_URL) return kept();
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

/** The returns module's own contributions, with another loader for the note's code where one is given. */
function contributionsWith(load?: () => Promise<{ default: unknown }>): AdminContributions {
  if (load === undefined) return returns.contributions;
  const zones = returns.contributions.zones?.map((zone) => ({ ...zone, component: load }));
  return { ...returns.contributions, ...(zones === undefined ? {} : { zones }) };
}

async function openDialog(options: { load?: () => Promise<{ default: unknown }>; language?: 'en' | 'pl' } = {}): Promise<HTMLElement> {
  const language = options.language ?? 'en';
  const words = bundle(language);
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['customers:read', 'customers:manage', 'returns:read'] }),
        presence: modulePresence({ present: ['customers', 'returns'] }),
        contributions: [{ moduleId: 'returns', contributions: contributionsWith(options.load) }],
      },
    ),
    words,
    { language },
  );
  await userEvent.click(await screen.findByRole('button', { name: words['core']!['common.action.more']! }));
  await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: words['customers']!['detail.action.delete']! }));
  return screen.findByRole('dialog');
}

const confirmIn = (dialog: HTMLElement): Promise<void> =>
  userEvent.click(within(dialog).getByRole('button', { name: cu['detail.confirm.delete.action']! }));

describe('deleting a customer to whom a refund is still owed (#905)', () => {
  it('says that the refund’s account number is kept, and deletes on one confirm', async () => {
    const dialog = await openDialog();
    expect(await within(dialog).findByText(rt['customerDelete.refundAccountKept']!)).toBeInTheDocument();
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it('says nothing when nothing is owed', async () => {
    kept = () => Promise.resolve({ data: { count: 0 } });
    const dialog = await openDialog();
    await waitFor(() => expect(keptReads()).toHaveLength(1));
    expect(within(dialog).queryByText(rt['customerDelete.refundAccountKept']!)).toBeNull();
    expect(within(dialog).queryByText(rt['customerDelete.refundAccountReadFailed']!)).toBeNull();
  });

  it('says it when it cannot be read, and still deletes', async () => {
    kept = () => Promise.reject(new ApiError(500, { error: { code: 'INTERNAL', message: 'No.' } } as never));
    const dialog = await openDialog();
    expect(await within(dialog).findByText(rt['customerDelete.refundAccountReadFailed']!)).toHaveAttribute('role', 'alert');
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it('tells an operator who confirms before the answer is back, and deletes nothing yet', async () => {
    let reply: (value: unknown) => void = () => undefined;
    kept = () => new Promise((done) => { reply = done; });
    const dialog = await openDialog();
    await waitFor(() => expect(keptReads()).toHaveLength(1));
    await confirmIn(dialog);
    reply({ data: { count: 1 } });
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(rt['customerDelete.refundAccountFound']!));
    expect(writes).toEqual([]);
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it('tells an operator who confirms before a failed read is back, and deletes on a second confirm', async () => {
    let refuse: (error: unknown) => void = () => undefined;
    kept = () => new Promise((_done, no) => { refuse = no; });
    const dialog = await openDialog();
    await waitFor(() => expect(keptReads()).toHaveLength(1));
    await confirmIn(dialog);
    refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'No.' } } as never));
    await waitFor(() => expect(within(dialog).getAllByRole('alert')[0]).toHaveTextContent(rt['customerDelete.refundAccountReadFailed']!));
    expect(writes).toEqual([]);
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it("says it when the note's code cannot be loaded, and deletes only on a second, deliberate confirm", async () => {
    const noise = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fail: () => void = () => undefined;
    const load = () => new Promise<{ default: unknown }>((_done, refuse) => { fail = () => refuse(new Error('chunk')); });
    const dialog = await openDialog({ load });
    await confirmIn(dialog);
    fail();
    // Issue #3998 — the module by its translated name, not its id.
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(`(module: ${bundle('en')['returns']!['module.name']})`));

    expect(writes).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: cu['detail.confirm.delete.anyway']! }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
    noise.mockRestore();
  });

  it('says it in Polish too', async () => {
    const dialog = await openDialog({ language: 'pl' });
    expect(await within(dialog).findByText(bundle('pl')['returns']!['customerDelete.refundAccountKept']!)).toBeInTheDocument();
    expect(core['common.action.more']).toBeTruthy();
  });
});
