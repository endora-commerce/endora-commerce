import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3099 — the dialog that deletes a customer asks whether the newsletter should stop too.
 *
 * `customers` hosts `customer.delete.choices` and names no contributor; the question is
 * `newsletter`'s real contribution. Every write lands in one ordered log, so "the deletion first,
 * then the unsubscribe" is the order of that log.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const deleteSpy = vi.fn();
const writes: string[] = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => {
        writes.push(`POST ${String(args[0])}`);
        return postSpy(...args);
      },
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
const newsletter = await import('../../../../packages/modules/newsletter/src/admin/index');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = (language: 'en' | 'pl'): Record<string, Record<string, string>> => ({
  customers: read(`../packages/modules/customers/i18n/${language}.json`),
  newsletter: read(`../packages/modules/newsletter/i18n/${language}.json`),
  core: read(`../packages/modules/_i18n/i18n/${language}.json`),
});
const core = bundle('en')['core']!;
const nl = bundle('en')['newsletter']!;
const cu = bundle('en')['customers']!;

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const CUSTOMER_URL = `/api/v1/admin/customers/${CUSTOMER_ID}`;
const SUBSCRIPTIONS_URL = `/api/v1/admin/newsletter/accounts/${CUSTOMER_ID}/subscriptions`;
const SUBSCRIBERS_URL = '/api/v1/admin/newsletter/subscribers';
const QUESTION = nl['customerDelete.label']!;

let deleted: boolean;
let subscriptions: () => Promise<unknown>;

const subscriber = (id: string, status: string): Record<string, unknown> => ({ id, status });
/** What the account owns, and the subscriber that has only its address. */
const answer = (owned: Array<Record<string, unknown>>, sameAddress: Record<string, unknown> | null = null) => () =>
  Promise.resolve({ data: { owned, sameAddress } });
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, { error: { code, message } } as never);

const newsletterReads = (): string[] =>
  getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path === SUBSCRIPTIONS_URL);

beforeEach(() => {
  deleted = false;
  writes.length = 0;
  getSpy.mockReset();
  postSpy.mockReset().mockResolvedValue({ data: {} });
  deleteSpy.mockReset().mockImplementation(() => {
    deleted = true;
    return Promise.resolve({ data: {} });
  });
  subscriptions = answer([subscriber('s1', 'active')]);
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
    if (path === SUBSCRIPTIONS_URL) return subscriptions();
    if (path.startsWith(`${SUBSCRIBERS_URL}/`)) return Promise.resolve({ data: { version: 3 } });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

/** The newsletter's own contributions, with another loader for the question's code where one is given. */
function contributionsWith(load?: () => Promise<{ default: unknown }>): AdminContributions {
  if (load === undefined) return newsletter.contributions;
  const zones = newsletter.contributions.zones?.map((zone) => ({ ...zone, component: load }));
  return { ...newsletter.contributions, ...(zones === undefined ? {} : { zones }) };
}

const question = () => import('../../../../packages/modules/newsletter/src/admin/zones/CustomerDeleteUnsubscribe');

async function openDialog(
  options: {
    permissions?: string[];
    present?: string[];
    language?: 'en' | 'pl';
    /** Stands in for the chunk of the newsletter's question; the real one by default. */
    load?: () => Promise<{ default: unknown }>;
  } = {},
): Promise<HTMLElement> {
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
        session: adminSession({
          permissions: options.permissions ?? ['customers:read', 'customers:manage', 'newsletter:read', 'newsletter:write'],
        }),
        presence: modulePresence({ present: options.present ?? ['customers', 'newsletter'] }),
        contributions: [{ moduleId: 'newsletter', contributions: contributionsWith(options.load) }],
      },
    ),
    words,
    { language },
  );
  await userEvent.click(await screen.findByRole('button', { name: words['core']!['common.action.more']! }));
  await userEvent.click(
    within(await screen.findByRole('menu')).getByRole('menuitem', { name: words['customers']!['detail.action.delete']! }),
  );
  return screen.findByRole('dialog');
}

const confirmIn = (dialog: HTMLElement): Promise<void> =>
  userEvent.click(within(dialog).getByRole('button', { name: cu['detail.confirm.delete.action']! }));

/** Runs a zero-delay timer at once, so before React has drawn what was read (issue #3498). */
function timersBeforeTheRedraw(): { mockRestore: () => void } {
  const real = globalThis.setTimeout;
  return vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...rest: never[]) => {
    if (delay !== 0) return real(callback, delay, ...rest);
    callback();
    return real(() => undefined, 0);
  }) as never);
}

describe('deleting a customer who has a newsletter subscription (#3099)', () => {
  it('leaves the focus on Restore, also when the page is drawn again late (#3498)', async () => {
    const dialog = await openDialog({ present: ['customers'] });
    const timers = timersBeforeTheRedraw();
    try {
      await confirmIn(dialog);
      const restore = await screen.findByRole('button', { name: cu['detail.action.restore']! });
      await waitFor(() => expect(restore).toHaveFocus());
    } finally {
      timers.mockRestore();
    }
  });

  it('asks, preselected, and unsubscribes after the deletion', async () => {
    const dialog = await openDialog();
    const box = await within(dialog).findByRole('checkbox', { name: QUESTION });
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleDescription(nl['customerDelete.help']!);
    expect(newsletterReads()).toHaveLength(1);
    expect(within(dialog).queryByRole('checkbox', { name: nl['customerDelete.addressLabel']! })).toBeNull();

    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`, `POST ${SUBSCRIBERS_URL}/s1/unsubscribe`]);
  });

  it('changes nothing in the newsletter when the operator clears the choice', async () => {
    const dialog = await openDialog();
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: QUESTION }));
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it("offers to end a subscription that has only the customer's address, not preselected", async () => {
    subscriptions = answer([], subscriber('s9', 'active'));
    const dialog = await openDialog();
    const box = await within(dialog).findByRole('checkbox', { name: nl['customerDelete.addressLabel']! });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(nl['customerDelete.addressHelp']!);
    expect(within(dialog).queryByRole('checkbox', { name: QUESTION })).toBeNull();

    await userEvent.click(box);
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`, `POST ${SUBSCRIBERS_URL}/s9/unsubscribe`]);
  });

  it('ends only what is chosen when both are there', async () => {
    subscriptions = answer([subscriber('s1', 'active')], subscriber('s9', 'pending'));
    const dialog = await openDialog();
    expect(await within(dialog).findByRole('checkbox', { name: QUESTION })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: nl['customerDelete.addressLabel']! })).not.toBeChecked();
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`, `POST ${SUBSCRIBERS_URL}/s1/unsubscribe`]);
  });

  it('keeps the dialog open when the unsubscribe fails, and a retry does not delete again', async () => {
    postSpy.mockRejectedValueOnce(refusal(500, 'INTERNAL', 'The newsletter did not answer.'));
    const dialog = await openDialog();
    await within(dialog).findByRole('checkbox', { name: QUESTION });
    await confirmIn(dialog);

    expect(await screen.findByRole('dialog', { name: 'Ewa Nowak is deleted' })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
        `${nl['customerDelete.part']!}: The newsletter did not answer.`,
      ),
    );
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: core['common.action.retry']! }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it('shows the deleted customer when the operator closes after a failed unsubscribe', async () => {
    postSpy.mockRejectedValue(refusal(500, 'INTERNAL', 'No.'));
    const dialog = await openDialog();
    await within(dialog).findByRole('checkbox', { name: QUESTION });
    await confirmIn(dialog);
    await userEvent.click(await screen.findByRole('button', { name: core['common.action.close']! }));
    expect(await screen.findByRole('button', { name: cu['detail.action.restore']! })).toBeInTheDocument();
  });

  it('unsubscribes nobody when the deletion is refused', async () => {
    deleteSpy.mockRejectedValue(refusal(409, 'ORG_OWNER_DEPLETION', 'This customer is the last administrator.'));
    const dialog = await openDialog();
    await within(dialog).findByRole('checkbox', { name: QUESTION });
    await confirmIn(dialog);
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This customer is the last administrator.'));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('asks an operator who confirms before the answer is back, and deletes nothing yet', async () => {
    let reply: (value: unknown) => void = () => undefined;
    subscriptions = () => new Promise((done) => { reply = done; });
    const dialog = await openDialog();
    await waitFor(() => expect(newsletterReads()).toHaveLength(1));
    await confirmIn(dialog);
    reply(await answer([subscriber('s1', 'active')])());
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(nl['customerDelete.found']!));
    expect(writes).toEqual([]);
    expect(within(dialog).getByRole('checkbox', { name: QUESTION })).toBeChecked();
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toHaveLength(2);
  });

  it("waits for the question's code when the operator confirms before it has loaded", async () => {
    let arrive: () => void = () => undefined;
    const load = () => new Promise<{ default: unknown }>((done) => { arrive = () => void question().then(done); });
    const dialog = await openDialog({ load });
    await confirmIn(dialog);
    expect(writes).toEqual([]);
    arrive();
    const box = await within(dialog).findByRole('checkbox', { name: QUESTION });
    await waitFor(() => expect(box).toBeEnabled());
    expect(within(dialog).getByRole('alert')).toHaveTextContent(nl['customerDelete.found']!);
    expect(writes).toEqual([]);
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`, `POST ${SUBSCRIBERS_URL}/s1/unsubscribe`]);
  });

  it("says it when the question's code cannot be loaded, and deletes only on a second, deliberate confirm", async () => {
    const noise = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fail: () => void = () => undefined;
    const load = () => new Promise<{ default: unknown }>((_done, refuse) => { fail = () => refuse(new Error('chunk')); });
    const dialog = await openDialog({ load });
    await confirmIn(dialog);
    fail();
    // Issue #3998 — the module by its translated name, not its id.
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(`(module: ${bundle('en')['newsletter']!['module.name']})`));

    expect(writes).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete anyway' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
    noise.mockRestore();
  });

  it('does not wait for the code for ever', async () => {
    const dialog = await openDialog({ load: () => new Promise(() => undefined) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(within(dialog).getByRole('button', { name: cu['detail.confirm.delete.action']! }));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(within(dialog).getByRole('alert')).toHaveTextContent(cu['detail.confirm.delete.questionsLate']!);
      expect(within(dialog).getByRole('button', { name: core['common.action.cancel']! })).not.toHaveAttribute('aria-disabled');
      expect(writes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries what is left when the second of two unsubscribes fails', async () => {
    subscriptions = answer([subscriber('s1', 'active'), subscriber('s2', 'active')]);
    postSpy.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(refusal(500, 'INTERNAL', 'No.'));
    const dialog = await openDialog();
    await within(dialog).findByRole('checkbox', { name: QUESTION });
    await confirmIn(dialog);
    await userEvent.click(await screen.findByRole('button', { name: core['common.action.retry']! }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(writes.slice(1)).toEqual([
      `POST ${SUBSCRIBERS_URL}/s1/unsubscribe`,
      `POST ${SUBSCRIBERS_URL}/s2/unsubscribe`,
      `POST ${SUBSCRIBERS_URL}/s2/unsubscribe`,
    ]);
  });

  it('locks the choice while it is being written, and an old error goes when the choice changes', async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    deleteSpy.mockImplementation(() => new Promise((_done, no) => { refuse = no; }));
    const dialog = await openDialog();
    const box = await within(dialog).findByRole('checkbox', { name: QUESTION });
    await confirmIn(dialog);
    await waitFor(() => expect(box).toBeDisabled());
    refuse(refusal(409, 'ORG_OWNER_DEPLETION', 'This customer is the last administrator.'));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('last administrator'));
    expect(box).toBeEnabled();
    await userEvent.click(box);
    expect(within(dialog).getByRole('alert')).toBeEmptyDOMElement();
  });

  it('says it when the subscription cannot be read, and still deletes', async () => {
    subscriptions = () => Promise.reject(refusal(500, 'INTERNAL', 'No.'));
    const dialog = await openDialog();
    expect(await within(dialog).findByText(nl['customerDelete.readFailed']!)).toHaveAttribute('role', 'alert');
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it('asks nothing without a subscription', async () => {
    subscriptions = answer([]);
    const dialog = await openDialog();
    await waitFor(() => expect(newsletterReads()).toHaveLength(1));
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it.each([
    ['the newsletter is switched off', { present: ['customers'] }],
    ['the operator may not read subscribers', { permissions: ['customers:read', 'customers:manage', 'newsletter:write'] }],
    ['the operator may not unsubscribe', { permissions: ['customers:read', 'customers:manage', 'newsletter:read'] }],
  ])('asks and requests nothing when %s', async (_name, options) => {
    const dialog = await openDialog(options);
    await confirmIn(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(newsletterReads()).toEqual([]);
    expect(writes).toEqual([`DELETE ${CUSTOMER_URL}`]);
  });

  it('asks in Polish too', async () => {
    const dialog = await openDialog({ language: 'pl' });
    expect(await within(dialog).findByRole('checkbox', { name: bundle('pl')['newsletter']!['customerDelete.label']! })).toBeChecked();
  });
});
