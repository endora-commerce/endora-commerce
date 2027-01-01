import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * A promotion's rule may name an organization that the picker does not list. Opening and
 * saving the promotion keeps the condition, and so does picking another organization.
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
      patch: (...args: unknown[]) => putSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { PromotionEditPage } = await import(
  '../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage'
);

const CORE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8'),
) as Record<string, string>;

const ID = '00000000-0000-4000-8000-00000000p001';
const PROMOTION = {
  id: ID,
  name: 'Summer sale',
  description: null,
  code: null,
  isActive: true,
  priority: 0,
  stopFurther: false,
  validFrom: null, validUntil: null, minCartSubtotal: null, organizationId: null, customerGroupId: null,
  productId: null, categoryId: null, criteria: [],
  action: { type: 'percentage_off_cart', percent: 10 },
  rule: { kind: 'condition', field: { kind: 'builtin', key: 'organization' }, op: 'in', values: ['org-unlisted'] },
  ruleId: null,
  usageLimitGlobal: null,
  usageLimitPerOrganization: null,
  usageLimitPerCustomer: null,
};

async function renderEditor(): Promise<void> {
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/promotions/${ID}`) return Promise.resolve({ data: PROMOTION });
    if (path.includes('/rule-targets/')) {
      const items = path.includes('/organizations') && !path.includes('ids=') ? [{ id: 'org-1', name: 'Acme', taxId: null }] : [];
      return Promise.resolve({ data: { items } });
    }
    return Promise.resolve({ data: [] });
  });
  putSpy.mockResolvedValue({ data: PROMOTION });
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
    { core: CORE_EN },
  );
  await screen.findByDisplayValue('Summer sale');
}

const values = (): Promise<HTMLElement> => screen.findByRole('button', { name: CORE_EN['ruleBuilder.values.label']! });

async function savedRule(): Promise<{ values: string[] }> {
  await userEvent.click(screen.getByRole('button', { name: CORE_EN['promotions.edit.save']! }));
  await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
  return (putSpy.mock.calls[0]![1] as { rule: { values: string[] } }).rule;
}

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
});

describe('PromotionEditPage — an organization the picker does not list', () => {
  it('is named as such, and a save keeps the condition', async () => {
    await renderEditor();
    const trigger = await values();
    await waitFor(() => expect(trigger.textContent).toBe(CORE_EN['ruleBuilder.values.unlisted']));
    expect(await savedRule()).toEqual(PROMOTION.rule);
  });

  it('stays in the condition when another organization is picked', async () => {
    await renderEditor();
    await userEvent.click(await values());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Acme' }));
    expect((await savedRule()).values).toEqual(['org-1', 'org-unlisted']);
  });
});
