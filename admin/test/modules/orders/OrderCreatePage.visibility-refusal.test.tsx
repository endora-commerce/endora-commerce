import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { byId } from '../../helpers/developer-ids';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { orgSalesChannels } from './org-sales-channels';

/**
 * `specs/202-product-visibility-rules/` T087a (FR-037, FR-039, US1-13, RQ-2 C) — **Create order**
 * when a line's product is outside the administrator's visibility category.
 *
 * Both the live preview and the create answer `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, naming
 * each offending line as `{ path: 'items.<i>' }` — the index in the `items` the page **sent**,
 * which leaves out a line whose quantity is not valid — and no product (TM-15). The screen marks
 * those lines in words and with an icon, ties the mark to the line's quantity field, and says the
 * server's sentence once. A refused preview is a background answer: the form stays editable and
 * the focus stays where the operator is. A refused create takes the operator to the first marked
 * line. While a marked line stays, *Create order* waits, as it does for a line with no price.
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

const { OrderCreatePage } = await import('../../../../packages/modules/orders/src/admin/pages/OrderCreatePage');
const { ApiError } = await import('@endora-commerce/admin-kit/lib');

const REPO_ROOT = resolve(process.cwd(), '..');
function bundle(module: string): Record<string, string> {
  return JSON.parse(readFileSync(join(REPO_ROOT, `packages/modules/${module}/i18n/en.json`), 'utf8')) as Record<string, string>;
}
const CORE = bundle('_i18n');
const ORDERS = bundle('orders');
const BUNDLE: Bundle = { core: CORE, orders: ORDERS };
const core = (key: string): string => {
  const value = CORE[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const orders = (key: string): string => {
  const value = ORDERS[key];
  if (value === undefined) throw new Error(`no orders key ${key}`);
  return value;
};

const SENTENCE = 'Some lines name a product outside your visibility category. Remove the marked lines and try again.';
const LIST_PATH = '/api/v1/admin/catalog/products';
const PRODUCTS = ['Alpha', 'Bravo', 'Charlie'].map((name) => ({
  id: `p-${name.toLowerCase()}`,
  sku: `SKU-${name.toUpperCase()}`,
  slug: name.toLowerCase(),
  name: `${name} widget`,
  status: 'active',
  type: 'simple',
  archivedAt: null,
}));
const CUSTOMER = { id: 'cust-1', email: 'jan@acme.test', firstName: 'Jan', lastName: 'Kowalski', organizationName: 'Acme', organizationId: 'org-1' };
const ORG_ADDRESS = { id: 'addr-1', recipientName: 'Acme HQ', street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL', isDefault: true };

interface PreviewBody {
  items: Array<{ productId: string; quantity: number }>;
}

/** Products the preview refuses as outside the category, by product id. */
let refusedProducts = new Set<string>();
/** What the next create answers: a reply, or the error it is refused with. */
let createAnswer: unknown = { data: { id: 'new-order-1' } };
/** When set, the preview fails without an envelope. */
let previewDown = false;

function refusal(details: unknown): InstanceType<typeof ApiError> {
  return new ApiError(422, {
    error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message: SENTENCE, details: details as never },
  });
}

function servePreview(body: PreviewBody): Promise<unknown> {
  if (previewDown) return Promise.reject(new TypeError('Failed to fetch'));
  const refused = body.items.flatMap((it, i) => (refusedProducts.has(it.productId) ? [{ path: `items.${i}` }] : []));
  if (refused.length > 0) return Promise.reject(refusal(refused));
  const lines = body.items.map((it) => ({ productId: it.productId, quantity: it.quantity, unitPrice: '10.00', currency: 'PLN', lineTotal: 10 * it.quantity }));
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  return Promise.resolve({
    data: {
      lines,
      summary: { subtotal, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, total: subtotal, currency: 'PLN' },
      messages: [],
    },
  });
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  refusedProducts = new Set();
  createAnswer = { data: { id: 'new-order-1' } };
  previewDown = false;
  getSpy.mockImplementation((path: string) => {
    if (path.includes('/addresses')) return Promise.resolve({ data: { personal: [], organization: [ORG_ADDRESS] } });
    if (path === '/api/v1/admin/customers/cust-1') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith(`${LIST_PATH}?`)) {
      const q = (new URLSearchParams(path.split('?')[1]).get('q') ?? '').toLowerCase();
      const rows = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
      return Promise.resolve({
        data: rows,
        pagination: { page: 0, pageSize: 20, total: rows.length },
        counts: { all: rows.length, active: rows.length, inactive: 0, archived: 0 },
      });
    }
    if (path.endsWith('/sales-channels')) {
      return Promise.resolve(orgSalesChannels([{ id: 'chan-1', code: 'CH', name: { 'en-US': 'Channel 1' }, active: true }]));
    }
    if (path.startsWith('/api/v1/admin/payment-methods')) {
      return Promise.resolve({ data: [{ id: 'pay-1', code: 'PM', name: { 'en-US': 'Payment 1' }, status: 'active' }] });
    }
    if (path.startsWith('/api/v1/admin/delivery-methods')) {
      return Promise.resolve({ data: [{ id: 'del-1', code: 'DM', name: { 'en-US': 'Delivery 1' }, status: 'active' }] });
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body: unknown) => {
    if (path.endsWith('/orders/preview')) return servePreview(body as PreviewBody);
    if (path === '/api/v1/admin/orders') {
      return createAnswer instanceof Error ? Promise.reject(createAnswer) : Promise.resolve(createAnswer);
    }
    return Promise.resolve({ data: {} });
  });
});

async function renderPage(): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/new?customerAccountId=cust-1&salesChannelId=chan-1']}>
        <OrderCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders'] }) },
    ),
    BUNDLE,
  );
  await screen.findByText(core('orderCreate.items.empty'));
}

type User = ReturnType<typeof userEvent.setup>;

async function addLine(user: User, name: string): Promise<void> {
  const quick = screen.getByRole('combobox', { name: core('orderCreate.items.quickSearch') });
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

async function pickOption(user: User, combo: HTMLElement, optionLabel: string): Promise<void> {
  await user.click(combo);
  await user.click(await screen.findByRole('option', { name: new RegExp(optionLabel) }));
}

function lineRow(name: string): HTMLElement {
  const row = screen.getByText(name, { selector: '[data-line-name]' }).closest('tr');
  if (!row) throw new Error(`no line row for ${name}`);
  return row as HTMLElement;
}
const qtyInput = (name: string): HTMLInputElement =>
  screen.getByRole('textbox', { name: `${core('orderCreate.field.quantity')} ${name}` }) as HTMLInputElement;
const submitButton = (): HTMLButtonElement => screen.getByRole('button', { name: core('orderCreate.submit') }) as HTMLButtonElement;
const previewBodies = (): PreviewBody[] =>
  postSpy.mock.calls.filter(([path]) => String(path).endsWith('/orders/preview')).map(([, body]) => body as PreviewBody);

describe('OrderCreatePage — a preview refused for a line outside the visibility category (FR-039)', () => {
  it('marks the line at the index sent, says the sentence once and leaves the form editable', async () => {
    refusedProducts = new Set(['p-charlie']);
    const user = userEvent.setup();
    await renderPage();
    for (const product of PRODUCTS) await addLine(user, product.name);
    // Alpha's quantity is not valid: it is left out of the request, so Charlie is items.1.
    await user.clear(qtyInput('Alpha widget'));
    await user.type(qtyInput('Alpha widget'), 'x');

    const note = orders('visibility.line.outside');
    await waitFor(() => expect(within(lineRow('Charlie widget')).getByText(note)).toBeInTheDocument());
    expect(previewBodies().at(-1)?.items.map((it) => it.productId)).toEqual(['p-bravo', 'p-charlie']);
    expect(within(lineRow('Bravo widget')).queryByText(note)).toBeNull();
    expect(within(lineRow('Alpha widget')).queryByText(note)).toBeNull();
    expect(within(lineRow('Charlie widget')).getByText(note).closest('[data-visibility-refused]')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(qtyInput('Charlie widget')).toHaveAttribute('aria-invalid', 'true');
    expect(qtyInput('Charlie widget')).toHaveAccessibleDescription(note);

    // The sentence once, in place of the generic preview failure.
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
    expect(screen.queryByText(core('orderCreate.preview.error'))).toBeNull();

    // Editable, and the focus stays where the operator was typing.
    expect(qtyInput('Alpha widget')).toHaveFocus();
    expect(qtyInput('Charlie widget')).toBeEnabled();
    expect(screen.getByRole('combobox', { name: core('orderCreate.items.quickSearch') })).toBeEnabled();
    expect(submitButton()).toBeDisabled();
  });

  it('clears the mark and the sentence once the marked line is removed and the preview answers', async () => {
    refusedProducts = new Set(['p-bravo']);
    const user = userEvent.setup();
    await renderPage();
    await addLine(user, 'Alpha widget');
    await addLine(user, 'Bravo widget');
    const note = orders('visibility.line.outside');
    await waitFor(() => expect(within(lineRow('Bravo widget')).getByText(note)).toBeInTheDocument());

    await user.click(within(lineRow('Bravo widget')).getByRole('button', { name: `${core('common.action.delete')} Bravo widget` }));
    await waitFor(() => expect(screen.queryByText(SENTENCE)).toBeNull());
    expect(screen.queryByText(note)).toBeNull();
  });

  it('a preview that fails without the refusal says the generic failure and marks nothing', async () => {
    previewDown = true;
    const user = userEvent.setup();
    await renderPage();
    await addLine(user, 'Alpha widget');
    await waitFor(() => expect(screen.getByText(core('orderCreate.preview.error'))).toBeInTheDocument());
    expect(screen.queryByText(orders('visibility.line.outside'))).toBeNull();
  });
});

describe('OrderCreatePage — a create refused for a line outside the visibility category (FR-037)', () => {
  it('marks the line at the index sent, says the sentence once and moves to that line', async () => {
    createAnswer = refusal([{ path: 'items.1' }]);
    const user = userEvent.setup();
    await renderPage();
    await pickOption(user, byId('paymentMethodId'), 'Payment 1');
    await pickOption(user, byId('deliveryMethodId'), 'Delivery 1');
    await addLine(user, 'Alpha widget');
    await addLine(user, 'Bravo widget');
    // The preview of both lines has answered (it passed): only then is the create the last word.
    await waitFor(() => expect(previewBodies().at(-1)?.items).toHaveLength(2));
    await waitFor(() => expect(submitButton()).toBeEnabled());

    await user.click(submitButton());
    const note = orders('visibility.line.outside');
    await waitFor(() => expect(within(lineRow('Bravo widget')).getByText(note)).toBeInTheDocument());
    expect(within(lineRow('Alpha widget')).queryByText(note)).toBeNull();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
    expect(screen.getByText(SENTENCE).closest('[role="alert"]')).not.toBeNull();
    expect(qtyInput('Bravo widget')).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(qtyInput('Bravo widget')).toHaveFocus());
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(submitButton()).toBeDisabled();
  });
});

describe('OrderCreatePage — the refusal around the line (review fixes)', () => {
  it('a create refused for a line added into the first group after a later group’s line marks the line sent first', async () => {
    // Alpha sits in Hall B; Bravo is added into the empty Hall A afterwards, so the form holds
    // [Alpha, Bravo] while the create sends Hall A first: Bravo is items.0.
    createAnswer = refusal([{ path: 'items.0' }]);
    const user = userEvent.setup();
    await renderPage();
    await pickOption(user, byId('paymentMethodId'), 'Payment 1');
    await pickOption(user, byId('deliveryMethodId'), 'Delivery 1');
    await addLine(user, 'Alpha widget');
    for (const name of ['Hall A', 'Hall B']) {
      await user.click(screen.getByRole('button', { name: orders('lineGroups.addGroup') }));
      await user.type(screen.getAllByRole('textbox', { name: orders('lineGroups.groupName') }).at(-1)!, name);
    }
    await user.click(screen.getByRole('button', { name: orders('lineGroups.moveToGroup').replace('{name}', 'Alpha widget') }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hall B' }));
    await addToGroup(user, 'Hall A', 'Bravo widget', orders('lineGroups.addProduct'));
    // The preview of the lines in their sent order has answered: only then is the create the last word.
    await waitFor(() => expect(previewBodies().at(-1)?.items.map((it) => it.productId)).toEqual(['p-bravo', 'p-alpha']));
    await waitFor(() => expect(submitButton()).toBeEnabled());

    await user.click(submitButton());
    const note = orders('visibility.line.outside');
    await waitFor(() => expect(within(lineRow('Bravo widget')).getByText(note)).toBeInTheDocument());
    const create = postSpy.mock.calls.find(([path]) => path === '/api/v1/admin/orders');
    expect((create?.[1] as PreviewBody).items.map((it) => it.productId)).toEqual(['p-bravo', 'p-alpha']);
    expect(within(lineRow('Alpha widget')).queryByText(note)).toBeNull();
    await waitFor(() => expect(qtyInput('Bravo widget')).toHaveFocus());
  });

  it('while a marked line holds Create back, the bar says why, tied to the button; removing the line lifts both', async () => {
    createAnswer = refusal([{ path: 'items.1' }]);
    const user = userEvent.setup();
    await renderPage();
    await pickOption(user, byId('paymentMethodId'), 'Payment 1');
    await pickOption(user, byId('deliveryMethodId'), 'Delivery 1');
    await addLine(user, 'Alpha widget');
    await addLine(user, 'Bravo widget');
    await waitFor(() => expect(previewBodies().at(-1)?.items).toHaveLength(2));
    await waitFor(() => expect(submitButton()).toBeEnabled());
    expect(screen.queryByText(orders('visibility.refused.hint'))).toBeNull();

    await user.click(submitButton());
    await waitFor(() => expect(submitButton()).toBeDisabled());
    expect(submitButton()).toHaveAccessibleDescription(orders('visibility.refused.hint'));
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);

    await user.click(within(lineRow('Bravo widget')).getByRole('button', { name: `${core('common.action.delete')} Bravo widget` }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText(orders('visibility.refused.hint'))).toBeNull();
  });

  it('the preview answer is said in a polite region that was there before it (not an interrupting alert)', async () => {
    refusedProducts = new Set(['p-alpha']);
    const user = userEvent.setup();
    await renderPage();
    const region = document.querySelector('[data-preview-message]');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toBeEmptyDOMElement();

    await addLine(user, 'Alpha widget');
    await waitFor(() => expect(within(region as HTMLElement).getByText(SENTENCE)).toBeInTheDocument());
    expect(screen.getByText(SENTENCE).closest('[role="alert"]')).toBeNull();
    // The same region carries the generic failure.
    expect(document.querySelector('[data-preview-message]')).toBe(region);
  });
});

