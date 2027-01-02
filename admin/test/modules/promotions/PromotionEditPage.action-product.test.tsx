import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #3990 — an action for one product asked for its bare id. */

const getSpy = vi.fn();
const postSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: (...args: unknown[]) => getSpy(...args),
    post: (...args: unknown[]) => postSpy(...args),
    put: (...args: unknown[]) => putSpy(...args),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const { PromotionEditPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const CORE = read('../packages/modules/_i18n/i18n/en.json');
const TEXT = read('../packages/modules/promotions/i18n/en.json');

const ID = '00000000-0000-4000-8000-00000000e001';
const CHAIR = '00000000-0000-4000-8000-0000000000a3';
const GONE = '00000000-0000-4000-8000-0000000000a4';
const LOOKUP = '/api/v1/admin/promotions/rule-targets/products';

function open(path: string, productId = CHAIR, permissions = ['*'], lookup?: () => Promise<unknown>): void {
  getSpy.mockImplementation((url: string) => {
    if (url === `/api/v1/admin/promotions/${ID}`) {
      return Promise.resolve({
        data: {
          id: ID, name: 'Chairs', code: null, description: null, isActive: true, status: 'active', priority: 0, stopFurther: false, kind: null,
          value: null, currency: null, validFrom: null, validUntil: null, minCartSubtotal: null, organizationId: null, customerGroupId: null,
          productId: null, categoryId: null, criteria: [], rule: { kind: 'all' }, ruleId: null, usageLimitGlobal: null,
          usageLimitPerOrganization: null, usageLimitPerCustomer: null,
          action: { type: 'buy_x_units_y_free', productId, buyUnits: 5, freeUnits: 1 },
        },
      });
    }
    if (url.startsWith(LOOKUP)) {
      if (lookup) return lookup();
      return Promise.resolve({ data: { items: url.includes(CHAIR) ? [{ id: CHAIR, sku: 'CH-1', name: 'Oak chair' }] : [] } });
    }
    if (url.startsWith('/api/v1/admin/catalog/products?')) {
      return Promise.resolve({ data: [{ id: CHAIR, sku: 'CH-1', name: 'Oak chair', status: 'active', type: 'simple' }] });
    }
    if (url.startsWith('/api/v1/admin/catalog/products/')) return Promise.reject(new Error('403'));
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/promotions/new" element={<PromotionEditPage />} />
          <Route path="/promotions/:id" element={<PromotionEditPage />} />
          <Route path="/promotions" element={<p>the list</p>} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['promotions'] }), contributions: [] },
    ),
    { core: CORE, promotions: TEXT },
  );
}
const field = (): Promise<HTMLElement> => screen.findByRole('combobox', { name: CORE['promotions.actionField.productId']! });

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset().mockResolvedValue({ data: {} });
  putSpy.mockReset().mockResolvedValue({ data: {} });
});

it('asks for a product by name, and a save without one says so at the field', async () => {
  const user = userEvent.setup();
  open('/promotions/new');
  await user.type(await screen.findByLabelText(CORE['promotions.field.name']!), 'Chairs');
  fireEvent.change(screen.getByLabelText(CORE['promotions.edit.actionType']!), { target: { value: 'buy_x_units_y_free' } });
  const save = (): Promise<void> => user.click(screen.getByRole('button', { name: CORE['promotions.edit.save']! }));
  await save();
  const product = await field();
  await waitFor(() => expect(product).toHaveFocus());
  expect(product).toBeInvalid();
  expect(product).toHaveAccessibleDescription(TEXT['edit.actionProduct.missing']!);
  expect(postSpy).not.toHaveBeenCalled();

  await user.type(product, 'oak');
  await user.click(await screen.findByRole('option', { name: /Oak chair/ }));
  expect(await field()).toBeValid();
  await save();
  expect(await screen.findByText('the list')).toBeInTheDocument();
  expect((postSpy.mock.calls[0]![1] as { action: unknown }).action).toMatchObject({ productId: CHAIR });
});

it('a role that may not open the catalogue sets the product by its id, and reads its name', async () => {
  const user = userEvent.setup();
  open(`/promotions/${ID}`, GONE, ['promotions:read', 'promotions:write']);
  const product = await screen.findByRole('textbox', { name: CORE['promotions.actionField.productId']! });
  expect(product).toHaveValue(GONE);
  await waitFor(() => expect(product).toHaveAccessibleDescription(TEXT['edit.actionProduct.unavailable']!));
  fireEvent.change(product, { target: { value: CHAIR } });
  await waitFor(() => expect(product).toHaveAccessibleDescription('Oak chair'));
  await user.click(screen.getByRole('button', { name: CORE['promotions.edit.save']! }));
  await waitFor(() => expect(putSpy).toHaveBeenCalled());
  expect((putSpy.mock.calls[0]![1] as { action: unknown }).action).toMatchObject({ productId: CHAIR });
});

it('offers the picker once the name of the stored product is there', async () => {
  let answer: (value: unknown) => void = () => undefined;
  open(`/promotions/${ID}`, CHAIR, ['*'], () => new Promise((done) => { answer = done; }));
  const waiting = await screen.findByLabelText(CORE['promotions.actionField.productId']!);
  expect(waiting).toBeDisabled();
  expect(screen.queryByRole('combobox', { name: CORE['promotions.actionField.productId']! })).toBeNull();
  answer({ data: { items: [{ id: CHAIR, sku: 'CH-1', name: 'Oak chair' }] } });
  expect(await field()).toHaveValue('Oak chair');
});

it('says that the product is unavailable, and a save keeps it', async () => {
  const user = userEvent.setup();
  open(`/promotions/${ID}`, GONE);
  await waitFor(async () => expect(await field()).toHaveValue(TEXT['edit.actionProduct.unavailable']!));
  await user.type(screen.getByLabelText(CORE['promotions.field.name']!), ' sale');
  await user.click(screen.getByRole('button', { name: CORE['promotions.edit.save']! }));
  await waitFor(() => expect(putSpy).toHaveBeenCalled());
  expect((putSpy.mock.calls[0]![1] as { action: unknown }).action).toMatchObject({ productId: GONE });
});
