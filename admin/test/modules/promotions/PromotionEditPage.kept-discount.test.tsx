import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * A stored promotion the form cannot edit keeps its discount and its rule through a save. The form
 * used to put a new promotion's "10 % off the cart" in place of a missing action, and "every cart"
 * in place of a linked rule it had not read, and sent both with every save.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { PromotionEditPage } = await import(
  '../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage'
);

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const CORE_EN = read('../packages/modules/_i18n/i18n/en.json');
const PROMOTIONS_EN = read('../packages/modules/promotions/i18n/en.json');

const ID = '00000000-0000-4000-8000-00000000p001';
const RULE_ID = '00000000-0000-4000-8000-00000000r001';
const BIG_CARTS = { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [500] };
const OLDER = {
  id: ID,
  name: 'Imported',
  description: null,
  code: null,
  isActive: true,
  priority: 0,
  stopFurther: false,
  kind: 'amount_off',
  value: 12.5,
  currency: 'PLN',
  validFrom: null,
  validUntil: null,
  minCartSubtotal: null,
  organizationId: null,
  customerGroupId: null,
  productId: null,
  categoryId: null,
  criteria: [] as unknown[],
  action: null as unknown,
  rule: null,
  ruleId: null as string | null,
  usageLimitGlobal: null,
  usageLimitPerOrganization: null,
  usageLimitPerCustomer: null,
};
const LINKED = {
  ...OLDER,
  kind: null,
  value: null,
  currency: null,
  action: { type: 'percentage_off_cart', percent: 15 },
  ruleId: RULE_ID,
};

async function open(promotion: typeof OLDER | typeof LINKED, rules: () => Promise<unknown>): Promise<void> {
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/promotions/${ID}`) return Promise.resolve({ data: promotion });
    if (path === '/api/v1/admin/promotion-rules') return rules();
    if (path.includes('/rule-targets/')) return Promise.resolve({ data: { items: [] } });
    return Promise.resolve({ data: [] });
  });
  putSpy.mockResolvedValue({ data: promotion });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/promotions/${ID}`]}>
        <Routes>
          <Route path="/promotions/:id" element={<PromotionEditPage />} />
          <Route path="/promotions" element={<p>the list</p>} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['promotions'] }),
        contributions: [],
      },
    ),
    { core: CORE_EN, promotions: PROMOTIONS_EN },
  );
  await screen.findByDisplayValue('Imported');
}

const noRules = (): Promise<unknown> => Promise.resolve({ data: [] });

async function describeAndSave(): Promise<Record<string, unknown>> {
  fireEvent.change(screen.getByLabelText(CORE_EN['promotions.field.description']!), { target: { value: 'New words' } });
  fireEvent.click(screen.getByRole('button', { name: CORE_EN['promotions.edit.save']! }));
  await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
  const body = putSpy.mock.calls[0]![1] as Record<string, unknown>;
  expect(body.description).toBe('New words');
  return body;
}

const actionType = (): HTMLSelectElement =>
  screen.getByLabelText<HTMLSelectElement>(CORE_EN['promotions.edit.actionType']!);
const shown = (select: HTMLSelectElement): string => select.selectedOptions[0]!.textContent!.replace(/\u00a0/g, ' ');

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
});

describe('PromotionEditPage — a discount the form cannot edit', () => {
  it.each([
    ['percent', { kind: 'percentage_off', value: 30, currency: null }, 'Percentage off: 30%'],
    ['amount', {}, 'Amount off: PLN 12.50'],
    ['free delivery', { kind: 'free_delivery', value: 0, currency: null }, 'Free delivery'],
    ['one product', { productId: '00000000-0000-4000-8000-00000000a001' }, 'Amount off: PLN 12.50'],
    ['one category', { categoryId: '00000000-0000-4000-8000-00000000a002' }, 'Amount off: PLN 12.50'],
  ])('shows the older discount and a save leaves it alone: %s', async (_name, over, label) => {
    await open({ ...OLDER, ...over } as typeof OLDER, noRules);
    expect(shown(actionType())).toBe(label);
    expect(screen.queryByText(/is limited to/) !== null).toBe('productId' in over || 'categoryId' in over);

    const body = await describeAndSave();
    expect(body).not.toHaveProperty('action');
    expect(body).not.toHaveProperty('kind');
    expect(body).not.toHaveProperty('rule');
  });

  it('keeps an action type it does not know', async () => {
    await open({ ...OLDER, kind: null, value: null, action: { type: 'overlay_points', points: 7 } } as never, noRules);
    expect(shown(actionType())).toBe('Action from another module (overlay_points)');
    expect(await describeAndSave()).not.toHaveProperty('action');
  });

  it('says that a chosen action replaces the older discount, and that its limit goes with it', async () => {
    await open({ ...OLDER, productId: '00000000-0000-4000-8000-00000000a001' } as never, noRules);
    fireEvent.change(actionType(), { target: { value: 'free_delivery' } });
    expect(screen.getByText(/this action replaces the stored discount/)).toHaveTextContent(/no longer applies/);
    expect((await describeAndSave()).action).toEqual({ type: 'free_delivery' });
  });

  it('can go back to the older discount before saving', async () => {
    await open(OLDER, noRules);
    fireEvent.change(actionType(), { target: { value: 'free_delivery' } });
    fireEvent.change(actionType(), { target: { value: '' } });
    expect(await describeAndSave()).not.toHaveProperty('action');
  });
});

describe('PromotionEditPage — a linked saved rule', () => {
  it('says that the rule could not be loaded, and a save does not send one', async () => {
    await open(LINKED, () => Promise.reject(new Error('no answer')));
    await screen.findByText(PROMOTIONS_EN['edit.linkedRule.notLoaded']!);
    expect(screen.queryByLabelText(CORE_EN['promotions.edit.ruleCopyFrom']!)).not.toBeInTheDocument();
    const body = await describeAndSave();
    expect(body).not.toHaveProperty('rule');
    expect(body.action).toEqual(LINKED.action);
  });

  it('does not send a rule while the saved rules are still being read', async () => {
    await open(LINKED, () => new Promise(() => undefined));
    await screen.findByText(PROMOTIONS_EN['edit.linkedRule.loading']!);
    expect(await describeAndSave()).not.toHaveProperty('rule');
  });

  it('asks again on Retry, and keeps the link of a rule it then shows', async () => {
    let fail = true;
    await open(LINKED, () =>
      fail
        ? Promise.reject(new Error('no answer'))
        : Promise.resolve({ data: [{ id: RULE_ID, name: 'Big carts', definition: BIG_CARTS }] }),
    );
    await screen.findByText(PROMOTIONS_EN['edit.linkedRule.notLoaded']!);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: CORE_EN['common.action.retry']! }));
    await screen.findByLabelText(CORE_EN['promotions.edit.ruleCopyFrom']!);
    expect(await describeAndSave()).not.toHaveProperty('rule');
  });
});
