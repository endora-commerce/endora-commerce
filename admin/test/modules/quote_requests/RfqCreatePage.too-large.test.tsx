import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * Issue #943 — **Create quote request** refused `413 QUOTE_REQUEST_TOO_LARGE`: the body is past
 * the operator's limit (8 MiB). The screen says the server's sentence — shorten the notes or split
 * the quote — and keeps everything the operator prepared: the lines, their quantities and the
 * header note stay on the form, and nothing navigates away. The bundles are the shipped English
 * ones.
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

const SENTENCE = 'This quote request is too large to send. Shorten the notes, or split it into several quote requests.';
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

function tooLarge(): ApiError {
  return new ApiError(413, { error: { code: 'QUOTE_REQUEST_TOO_LARGE', message: SENTENCE } });
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  createAnswer = tooLarge();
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

async function readyWithThreeLines(user: User): Promise<void> {
  renderPage();
  await waitForContact(CUSTOMER.id);
  for (const product of PRODUCTS) await addLine(user, product.name);
  await waitFor(() => expect(saveButton()).toBeEnabled());
}

describe('RfqCreatePage — a quote request too large to send (issue #943)', () => {
  it('says the sentence and keeps the lines, their quantities and the header note', async () => {
    const user = userEvent.setup();
    await readyWithThreeLines(user);
    await user.clear(qtyInput('Bravo widget'));
    await user.type(qtyInput('Bravo widget'), '7');
    const note = screen.getByLabelText(core('rfqCreate.field.headerNote')) as HTMLTextAreaElement;
    await user.type(note, 'Dostawa na bramę północną.');
    await user.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));

    await waitFor(() => expect(screen.getByText(SENTENCE)).toBeInTheDocument());
    expect(screen.getByText(SENTENCE).closest('[role="alert"]')).not.toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();
    for (const product of PRODUCTS) expect(lineRow(product.name)).toBeInTheDocument();
    expect(qtyInput('Bravo widget').value).toBe('7');
    expect((screen.getByLabelText(core('rfqCreate.field.headerNote')) as HTMLTextAreaElement).value).toBe(
      'Dostawa na bramę północną.',
    );
    // The operator may shorten the notes and send it again.
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });
});
