import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectDetail, ProjectLink } from '@endora-commerce/contracts';
import { setMobileViewport } from '../../setup';
import { ORGANIZATION_ID, PROJECT_ID, detail, en, pl, renderProjects } from './projects-fixtures';

/**
 * A Project's *Linked records* tab (`specs/163-projects-and-tasks/`, User
 * Story 6 — tasks T091 and T096; `contracts/admin-surfaces.md` §2, spec
 * FR-021 – FR-024).
 *
 * Orders, Quote Requests and Opportunities, a group each. A record is shown
 * with its number (a link to it), status and amount — or as *unavailable*
 * when the reader may not read it, it is gone, or its module is off. A writer
 * links a record of one of the Project's Organizations through a picker per
 * kind, offered only while the kind's module is on and the writer holds the
 * code that module reads its records with, and unlinks any record.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const deleteSpy = vi.fn();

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
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { LinkedRecordsTab } = await import(
  '../../../../packages/modules/projects/src/admin/pages/project-detail/tabs/LinkedRecordsTab'
);

const LINKS_PATH = `/api/v1/admin/projects/${PROJECT_ID}/links`;
const SECOND_ORG = '00000000-0000-4000-8000-0000000000a2';
const ORDER_ID = '00000000-0000-4000-8000-0000000000c1';
const FREE_ORDER_ID = '00000000-0000-4000-8000-0000000000c2';
const QUOTE_ID = '00000000-0000-4000-8000-0000000000c3';
const OPPORTUNITY_ID = '00000000-0000-4000-8000-0000000000c4';

const ALL_READ = ['projects:read', 'projects:write', 'orders:read', 'rfqs:handle', 'crm:read'];
const EVERY_OWNER = ['projects', 'orders', 'quote_requests', 'crm'];

function link(overrides: Partial<ProjectLink> & Pick<ProjectLink, 'id' | 'kind' | 'recordId'>): ProjectLink {
  return { available: false, linkedBy: null, linkedAt: '2026-10-26T10:00:00.000Z', ...overrides };
}

let links: ProjectLink[];

beforeEach(() => {
  setMobileViewport(false);
  for (const spy of [getSpy, postSpy, deleteSpy]) spy.mockReset();
  links = [
    link({
      id: '00000000-0000-4000-8000-0000000001a1',
      kind: 'order',
      recordId: ORDER_ID,
      available: true,
      number: 'ORD-1001',
      status: 'new',
      amount: '321.00',
      currency: 'PLN',
      href: `/orders/${ORDER_ID}`,
    }),
    link({ id: '00000000-0000-4000-8000-0000000001a2', kind: 'quote_request', recordId: QUOTE_ID }),
    link({
      id: '00000000-0000-4000-8000-0000000001a3',
      kind: 'opportunity',
      recordId: OPPORTUNITY_ID,
      available: true,
      number: 'OPP-000007',
      status: 'proposal',
      href: `/crm/opportunities/${OPPORTUNITY_ID}`,
    }),
  ];
  getSpy.mockImplementation((path: string) => {
    if (path === LINKS_PATH) return Promise.resolve({ data: links });
    if (path.startsWith('/api/v1/admin/orders?')) {
      return Promise.resolve({ data: [{ id: FREE_ORDER_ID, businessId: 'ORD-1002', status: 'new', total: 10, currency: 'PLN' }] });
    }
    if (path.startsWith('/api/v1/admin/quote-requests?')) return Promise.resolve({ data: [] });
    if (path.startsWith('/api/v1/admin/crm/opportunities?')) return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function project(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return detail({ organizations: [{ id: ORGANIZATION_ID, name: 'Acme' }], ...overrides });
}

async function renderTab(
  options: {
    project?: ProjectDetail;
    permissions?: readonly string[];
    present?: readonly string[];
    language?: 'en' | 'pl';
  } = {},
): Promise<void> {
  renderProjects(<LinkedRecordsTab project={options.project ?? project()} onChange={vi.fn()} reload={vi.fn(async () => {})} />, {
    permissions: options.permissions ?? ALL_READ,
    present: options.present ?? EVERY_OWNER,
    ...(options.language ? { language: options.language } : {}),
  });
  await screen.findByRole('heading', { name: (options.language === 'pl' ? pl : en)('links.group.order') });
}

const group = (kind: 'order' | 'quote_request' | 'opportunity'): HTMLElement =>
  screen.getByRole('heading', { name: en(`links.group.${kind}`) }).closest('section') as HTMLElement;

describe('Linked records', () => {
  it('lists the records by kind — number as a link, status and amount — and an unreadable one as unavailable', async () => {
    await renderTab();
    const orders = group('order');
    expect(within(orders).getByRole('link', { name: 'ORD-1001' })).toHaveAttribute('href', `/orders/${ORDER_ID}`);
    expect(within(orders).getByText('new')).toBeInTheDocument();
    expect(within(orders).getByText(/321/)).toBeInTheDocument();

    const quotes = group('quote_request');
    expect(within(quotes).getByText(en('links.unavailable'))).toBeInTheDocument();
    // The record itself is not a link; the group's own *New quote request* (207) is not a record.
    expect(within(within(quotes).getByRole('list')).queryByRole('link')).toBeNull();

    expect(within(group('opportunity')).getByRole('link', { name: 'OPP-000007' })).toBeInTheDocument();
  });

  it('offers records of the Project’s Organization only, and links the one chosen', async () => {
    postSpy.mockImplementation(() => {
      links = [...links, link({ id: '00000000-0000-4000-8000-0000000001a4', kind: 'order', recordId: FREE_ORDER_ID, available: true, number: 'ORD-1002' })];
      return Promise.resolve({ data: links.at(-1) });
    });
    await renderTab();
    const orders = group('order');
    await userEvent.click(within(orders).getByLabelText(en('links.add.record.order')));
    await userEvent.click(await screen.findByRole('option', { name: /ORD-1002/ }));
    const ordersQuery = getSpy.mock.calls.map(([path]) => path as string).find((path) => path.startsWith('/api/v1/admin/orders?'))!;
    expect(new URLSearchParams(ordersQuery.split('?')[1]).get('organizationId')).toBe(ORGANIZATION_ID);
    await userEvent.click(within(orders).getByRole('button', { name: en('links.add.submit.order') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(LINKS_PATH, { kind: 'order', recordId: FREE_ORDER_ID }));
    expect(await within(group('order')).findByText('ORD-1002')).toBeInTheDocument();
  });

  it('with two Organizations, asks which one first — offering the Project’s and no other', async () => {
    await renderTab({
      project: project({
        organizations: [
          { id: ORGANIZATION_ID, name: 'Acme' },
          { id: SECOND_ORG, name: 'Beta' },
        ],
      }),
    });
    const select = within(group('order')).getByLabelText(en('links.add.organization'));
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Acme', 'Beta']);
    await userEvent.selectOptions(select, SECOND_ORG);
    await userEvent.click(within(group('order')).getByLabelText(en('links.add.record.order')));
    await waitFor(() =>
      expect(
        getSpy.mock.calls
          .map(([path]) => path as string)
          .some((path) => path.startsWith('/api/v1/admin/orders?') && path.includes(`organizationId=${SECOND_ORG}`)),
      ).toBe(true),
    );
  });

  it('says which Project already holds a record, when the server names it', async () => {
    postSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'PROJECT_RECORD_ALREADY_LINKED',
          message: 'This record already belongs to a project.',
          details: { project: { id: '00000000-0000-4000-8000-0000000000f9', number: 'PRJ-000009', title: 'Other hall' } },
        },
      }),
    );
    await renderTab();
    const orders = group('order');
    await userEvent.click(within(orders).getByLabelText(en('links.add.record.order')));
    await userEvent.click(await screen.findByRole('option', { name: /ORD-1002/ }));
    await userEvent.click(within(orders).getByRole('button', { name: en('links.add.submit.order') }));
    expect(await within(orders).findByText(en('links.add.heldBy', { number: 'PRJ-000009', title: 'Other hall' }))).toBeInTheDocument();
  });

  it('unlinks a record, an unavailable one included', async () => {
    deleteSpy.mockImplementation(() => {
      links = links.filter((l) => l.kind !== 'quote_request');
      return Promise.resolve(undefined);
    });
    await renderTab();
    await userEvent.click(within(group('quote_request')).getByRole('button', { name: en('links.removeUnavailable') }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${LINKS_PATH}/00000000-0000-4000-8000-0000000001a2`));
    await waitFor(() => expect(within(group('quote_request')).queryByText(en('links.unavailable'))).toBeNull());
  });

  it('a switched-off module’s group keeps its links and offers no picker, and says why', async () => {
    await renderTab({ present: ['projects', 'orders', 'crm'] });
    const quotes = group('quote_request');
    expect(within(quotes).getByText(en('links.ownerOff.quote_request'))).toBeInTheDocument();
    expect(within(quotes).getByText(en('links.unavailable'))).toBeInTheDocument();
    expect(within(quotes).queryByLabelText(en('links.add.record.quote_request'))).toBeNull();
    // The others are untouched.
    expect(within(group('order')).getByLabelText(en('links.add.record.order'))).toBeInTheDocument();
  });

  it('offers a kind’s picker only to somebody who may read records of that kind', async () => {
    await renderTab({ permissions: ['projects:read', 'projects:write', 'orders:read'] });
    expect(within(group('order')).getByLabelText(en('links.add.record.order'))).toBeInTheDocument();
    expect(within(group('quote_request')).queryByLabelText(en('links.add.record.quote_request'))).toBeNull();
    expect(within(group('opportunity')).queryByLabelText(en('links.add.record.opportunity'))).toBeNull();
  });

  it('a reader sees the links and nothing to change', async () => {
    await renderTab({ project: project({ permissions: { canWrite: false, canConfigure: false } }) });
    expect(within(group('order')).getByRole('link', { name: 'ORD-1001' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Unlink/ })).toBeNull();
    expect(screen.queryByLabelText(en('links.add.record.order'))).toBeNull();
  });

  it('an internal Project says that nothing can be linked to it', async () => {
    links = [];
    await renderTab({ project: project({ organizations: [] }) });
    expect(screen.getByText(en('links.internal'))).toBeInTheDocument();
    expect(screen.queryByLabelText(en('links.add.record.order'))).toBeNull();
  });
});

/**
 * Issue #456 (owner ruling of 2026-11-07, PO ruling of 2026-11-08) — a linked
 * Quote Request is shown at the amount `quote_requests` publishes, with how
 * far it is agreed: no marker, *Partially agreed*, *Not yet agreed*, and `—`
 * with no marker when it has no price at all.
 */
describe.each(['en', 'pl'] as const)('Linked records — the agreement marker of a Quote Request (%s)', (language) => {
  const say = language === 'pl' ? pl : en;

  it('ships both markers', () => {
    expect({ partial: say('links.partiallyAgreed'), notYet: say('links.notYetAgreed') }).toEqual(
      language === 'en'
        ? { partial: 'Partially agreed', notYet: 'Not yet agreed' }
        : { partial: 'Częściowo uzgodnione', notYet: 'Jeszcze nieuzgodnione' },
    );
  });

  it('shows the four states', async () => {
    const quote = (n: number, shown: Partial<ProjectLink>): ProjectLink =>
      link({
        id: `00000000-0000-4000-8000-0000000001b${n}`,
        kind: 'quote_request',
        recordId: `00000000-0000-4000-8000-0000000000d${n}`,
        available: true,
        number: `QR-${n}`,
        status: 'Pending',
        currency: 'PLN',
        href: `/quote-requests/00000000-0000-4000-8000-0000000000d${n}`,
        ...shown,
      });
    links = [
      quote(1, { amount: '33.50', agreement: 'agreed' }),
      quote(2, { amount: '35.00', agreement: 'partial' }),
      quote(3, { amount: '39.00', agreement: 'none' }),
      quote(4, { agreement: 'none' }),
    ];
    await renderTab({ language });
    const quotes = screen.getByRole('heading', { name: say('links.group.quote_request') }).closest('section')!;
    const row = (n: number) => within(quotes).getByRole('link', { name: `QR-${n}` }).closest('li')!;
    const partial = say('links.partiallyAgreed');
    const notYet = say('links.notYetAgreed');

    expect(row(1)).toHaveTextContent(/33[.,]50/);
    expect(row(1)).not.toHaveTextContent(partial);
    expect(row(1)).not.toHaveTextContent(notYet);
    expect(row(2)).toHaveTextContent(/35[.,]00/);
    expect(row(2)).toHaveTextContent(partial);
    expect(row(3)).toHaveTextContent(/39[.,]00/);
    expect(row(3)).toHaveTextContent(notYet);
    expect(row(4)).toHaveTextContent('—');
    expect(row(4)).not.toHaveTextContent(partial);
    expect(row(4)).not.toHaveTextContent(notYet);
  });
});

/**
 * Issue #455 — a linked record's status, in the tab and in the link picker, is
 * the name its owner gives it in the reader's language: the server's
 * `statusName` in the tab, the owner list's own name in the picker, and the
 * code only when nothing names it.
 */
describe('Linked records — status names (issue #455)', () => {
  it('shows the status by the name the server resolved, not by its code', async () => {
    links = [
      link({
        id: '00000000-0000-4000-8000-0000000001c1',
        kind: 'order',
        recordId: ORDER_ID,
        available: true,
        number: 'ORD-1001',
        status: 'new',
        statusName: 'Nowe',
        href: `/orders/${ORDER_ID}`,
      }),
      link({
        id: '00000000-0000-4000-8000-0000000001c2',
        kind: 'opportunity',
        recordId: OPPORTUNITY_ID,
        available: true,
        number: 'OPP-000007',
        status: 'proposal',
        statusName: 'Propozycja',
        href: `/crm/opportunities/${OPPORTUNITY_ID}`,
      }),
    ];
    await renderTab({ language: 'pl' });
    const section = (kind: 'order' | 'opportunity') =>
      screen.getByRole('heading', { name: pl(`links.group.${kind}`) }).closest('section') as HTMLElement;
    expect(within(section('order')).getByText('Nowe')).toBeInTheDocument();
    expect(within(section('order')).queryByText('new')).toBeNull();
    expect(within(section('opportunity')).getByText('Propozycja')).toBeInTheDocument();
    expect(within(section('opportunity')).queryByText('proposal')).toBeNull();
  });

  it('names an Order’s and a Quote Request’s status in the picker as their owners do', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path === LINKS_PATH) return Promise.resolve({ data: [] });
      if (path.startsWith('/api/v1/admin/orders?')) {
        return Promise.resolve({
          data: [{ id: FREE_ORDER_ID, businessId: 'ORD-1002', status: 'new', statusName: { en: 'New', pl: 'Nowe' } }],
        });
      }
      if (path.startsWith('/api/v1/admin/quote-requests?')) {
        return Promise.resolve({
          data: [{ id: QUOTE_ID, businessId: 'QR-1', status: 'Pending', statusName: 'Oczekujące' }],
        });
      }
      if (path.startsWith('/api/v1/admin/crm/opportunities?')) return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    await renderTab({ language: 'pl' });
    const section = (kind: 'order' | 'quote_request') =>
      screen.getByRole('heading', { name: pl(`links.group.${kind}`) }).closest('section') as HTMLElement;

    await userEvent.click(within(section('order')).getByLabelText(pl('links.add.record.order')));
    const order = await screen.findByRole('option', { name: /ORD-1002/ });
    expect(order).toHaveTextContent('Nowe');
    expect(order).not.toHaveTextContent(/\bnew\b/);
    await userEvent.keyboard('{Escape}');

    await userEvent.click(within(section('quote_request')).getByLabelText(pl('links.add.record.quote_request')));
    const quote = await screen.findByRole('option', { name: /QR-1/ });
    expect(quote).toHaveTextContent('Oczekujące');
    expect(quote).not.toHaveTextContent('Pending');

    // Issue #317 — the quote request list is paged: the picker asks for one
    // bounded page, as it does of the orders list, rather than for every request.
    const quoteListPaths = getSpy.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith('/api/v1/admin/quote-requests?'));
    expect(quoteListPaths.length).toBeGreaterThan(0);
    for (const path of quoteListPaths) {
      const params = new URLSearchParams(path.split('?')[1]);
      expect(params.get('page')).toBe('1');
      expect(params.get('pageSize')).toBe('20');
    }
  });
});
