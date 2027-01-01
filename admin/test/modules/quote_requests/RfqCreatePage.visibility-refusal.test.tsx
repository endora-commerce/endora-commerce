import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * `specs/202-product-visibility-rules/` T087a (FR-041, US3-1) — **Create quote request** refused
 * with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. The refusal names each offending line as
 * `{ path: 'items.<i>' }`, the index in the `items` the page sent, and no product (TM-15). The
 * screen says the server's sentence once, beside the actions; marks each named line in words
 * and with an icon, never by colour alone; ties the mark to the line's field (`aria-invalid`,
 * `aria-describedby`); and takes the operator to the first marked line. Nothing was created, so
 * the form stays as it was. The bundles are the shipped English ones.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateSpy };
});

const { RfqCreatePage } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage');

function bundle(module: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE_EN = bundle('_i18n');
const QUOTE_EN = bundle('quote_requests');
const core = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const quote = (key: string): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value;
};

const SENTENCE = 'Some lines name a product outside your visibility category. Remove the marked lines and try again.';
const CREATE = '/api/v1/admin/quote-requests';
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  organizationName: 'Acme',
};
const PRODUCTS = ['Alpha', 'Bravo', 'Charlie'].map((name) => ({
  id: `p-${name.toLowerCase()}`,
  sku: `SKU-${name.toUpperCase()}`,
  slug: name.toLowerCase(),
  status: 'active',
  type: 'simple',
  name: `${name} widget`,
}));

/** What the next create answers: a reply, or an error it is refused with. */
let createAnswer: unknown;

function refusal(details: unknown): ApiError {
  return new ApiError(422, {
    error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message: SENTENCE, details: details as never },
  });
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  createAnswer = refusal([{ path: 'items.1' }]);
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/quote-requests/create-defaults') return Promise.resolve({ data: { validityDays: 30 } });
    const channels = organizationSalesChannelsAnswer(path);
    if (channels) return channels;
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) {
      const q = (new URLSearchParams(path.split('?')[1]).get('q') ?? '').toLowerCase();
      const rows = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
      return Promise.resolve({
        data: rows,
        pagination: { page: 0, pageSize: 20, total: rows.length },
        counts: { all: rows.length, active: rows.length, inactive: 0, archived: 0 },
      });
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) => {
    if (path === '/api/v1/admin/price-books/resolve') {
      return Promise.resolve(answerEveryLine(body as ResolveBody, () => '10.00'));
    }
    if (path === CREATE) return createAnswer instanceof Error ? Promise.reject(createAnswer) : Promise.resolve(createAnswer);
    return Promise.resolve({ data: {} });
  });
});

function renderPage(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/quote-requests/new?customerAccountId=00000000-0000-4000-8000-0000000c0001']}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

type User = ReturnType<typeof userEvent.setup>;

function lineRow(name: string): HTMLElement {
  const row = screen.getByText(name, { selector: '[data-line-name]' }).closest('tr');
  if (!row) throw new Error(`no line row for ${name}`);
  return row as HTMLElement;
}
const qtyInput = (name: string): HTMLInputElement =>
  screen.getByRole('textbox', { name: `${core('rfqCreate.field.quantity')} ${name}` }) as HTMLInputElement;
const saveButton = (): HTMLButtonElement => screen.getByRole('button', { name: core('rfqCreate.submit') }) as HTMLButtonElement;
const creates = (): Array<Record<string, unknown>> =>
  postSpy.mock.calls.filter(([path]) => path === CREATE).map(([, body]) => body as Record<string, unknown>);

async function addLine(user: User, name: string): Promise<void> {
  const quick = await screen.findByRole('combobox', { name: core('rfqCreate.items.quickSearch') });
  await user.clear(quick);
  await user.type(quick, name.split(' ')[0]!);
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
  await screen.findByText(name, { selector: '[data-line-name]' });
}

/** Through the group's own *Add product*: the product browser, one product ticked and added. */
async function addToGroup(user: User, group: string, name: string, addProduct: string): Promise<void> {
  await user.click(within(screen.getByRole('rowgroup', { name: group })).getByRole('button', { name: addProduct }));
  const dialog = await screen.findByRole('dialog');
  const box = await within(dialog).findByRole('checkbox', { name: `Select ${name}` });
  await user.click(box);
  await user.click(within(dialog).getByRole('button', { name: 'Add 1' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await screen.findByText(name, { selector: '[data-line-name]' });
}

async function readyWithThreeLines(user: User): Promise<void> {
  renderPage();
  await waitForContact(CUSTOMER.id);
  for (const product of PRODUCTS) await addLine(user, product.name);
  await waitFor(() => expect(saveButton()).toBeEnabled());
}

describe('RfqCreatePage — a line outside the visibility category (FR-041)', () => {
  it('marks the line the refusal names, says the sentence once and moves to that line', async () => {
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    await user.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));

    // The server's sentence, once, in the actions' alert — with nothing added to it.
    await waitFor(() => expect(screen.getAllByText(SENTENCE)).toHaveLength(1));
    expect(screen.getByText(SENTENCE).closest('[role="alert"]')).not.toBeNull();
    const alert = screen.getByText(SENTENCE).closest('[role="alert"]')!;
    for (const product of PRODUCTS) expect(alert.textContent).not.toContain(product.name);

    // The second line sent, marked in words; the others not.
    const note = quote('visibility.line.outside');
    expect(within(lineRow('Bravo widget')).getByText(note)).toBeInTheDocument();
    expect(within(lineRow('Alpha widget')).queryByText(note)).toBeNull();
    expect(within(lineRow('Charlie widget')).queryByText(note)).toBeNull();
    // Not by colour alone: an icon beside the words, hidden from assistive technology.
    expect(within(lineRow('Bravo widget')).getByText(note).closest('[data-visibility-refused]')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    expect(qtyInput('Bravo widget')).toHaveAttribute('aria-invalid', 'true');
    expect(qtyInput('Bravo widget')).toHaveAccessibleDescription(note);
    expect(qtyInput('Alpha widget')).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(qtyInput('Bravo widget')).toHaveFocus());

    // Nothing was created: the form is as it was, and stays editable.
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(qtyInput('Bravo widget')).toBeEnabled();
  });

  it('holds the request back while a marked line stays, and lets it go once it is removed', async () => {
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    await user.click(saveButton());
    await waitFor(() => expect(screen.getByText(quote('visibility.line.outside'))).toBeInTheDocument());
    expect(saveButton()).toBeDisabled();

    await user.click(within(lineRow('Bravo widget')).getByRole('button', { name: `${core('common.action.delete')} Bravo widget` }));
    expect(screen.queryByText(quote('visibility.line.outside'))).toBeNull();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    createAnswer = { data: { id: 'new', version: 1 } };
    await user.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(2));
    expect((creates()[1]!['items'] as unknown[]).length).toBe(2);
  });

  it('a refusal naming no line it can place says the sentence and marks nothing', async () => {
    createAnswer = refusal([{ path: 'items.9' }, { path: 'lines.0' }]);
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    await user.click(saveButton());
    await waitFor(() => expect(screen.getAllByText(SENTENCE)).toHaveLength(1));
    expect(screen.queryByText(quote('visibility.line.outside'))).toBeNull();
    expect(saveButton()).toBeEnabled();
  });
});

describe('RfqCreatePage — the refusal around the line (review fixes)', () => {
  it('a refusal for a line added into a group after an ungrouped one marks the line sent first', async () => {
    // Bravo is added into Hall A after Alpha (ungrouped): the form holds [Alpha, Bravo] while the
    // create sends Hall A first, so Bravo is items.0.
    createAnswer = refusal([{ path: 'items.0' }]);
    const user = userEvent.setup();
    renderPage();
    await waitForContact(CUSTOMER.id);
    await addLine(user, 'Alpha widget');
    await user.click(screen.getByRole('button', { name: quote('lineGroups.addGroup') }));
    await user.type(screen.getByRole('textbox', { name: quote('lineGroups.groupName') }), 'Hall A');
    await addToGroup(user, 'Hall A', 'Bravo widget', quote('lineGroups.addProduct'));
    await waitFor(() => expect(saveButton()).toBeEnabled());

    await user.click(saveButton());
    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(lineRow('Bravo widget')).getByText(note)).toBeInTheDocument());
    expect((creates()[0]!['items'] as Array<{ productId: string }>).map((it) => it.productId)).toEqual(['p-bravo', 'p-alpha']);
    expect(within(lineRow('Alpha widget')).queryByText(note)).toBeNull();
    await waitFor(() => expect(qtyInput('Bravo widget')).toHaveFocus());
  });

  it('while a marked line holds the create back, the bar says why; removing the line clears the reason and the sentence', async () => {
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    expect(screen.queryByText(quote('visibility.refused.hint'))).toBeNull();
    await user.click(saveButton());
    await waitFor(() => expect(screen.getByText(quote('visibility.refused.hint'))).toBeInTheDocument());
    // Both held-back create buttons carry the reason: Create and share, and Save without sharing.
    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAccessibleDescription(quote('visibility.refused.hint'));
    const hintId = screen.getByText(quote('visibility.refused.hint')).id;
    expect(document.querySelectorAll(`[aria-describedby~="${hintId}"]`)).toHaveLength(2);
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);

    await user.click(within(lineRow('Bravo widget')).getByRole('button', { name: `${core('common.action.delete')} Bravo widget` }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText(quote('visibility.refused.hint'))).toBeNull();
  });

  it('any other refusal stays when a line is removed', async () => {
    createAnswer = new ApiError(500, { error: { code: 'INTERNAL', message: 'The server failed.' } });
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    await user.click(saveButton());
    await waitFor(() => expect(screen.getByText('The server failed.')).toBeInTheDocument());
    await user.click(within(lineRow('Bravo widget')).getByRole('button', { name: `${core('common.action.delete')} Bravo widget` }));
    expect(screen.getByText('The server failed.')).toBeInTheDocument();
  });
});

