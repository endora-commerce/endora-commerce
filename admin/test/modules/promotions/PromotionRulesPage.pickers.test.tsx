import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { adminSession, withSession } from '../../helpers/render-with-session';

/** The rule library picks a condition's values from the promotion editor's lists (issue #3754). */

const get = vi.fn<(path: string) => Promise<unknown>>();
const put = vi.fn<(path: string, body: unknown) => Promise<unknown>>();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (path: string) => get(path),
      put: (path: string, body: unknown) => put(path, body),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { PromotionRulesPage } = await import(
  '../../../../packages/modules/promotions/src/admin/pages/PromotionRulesPage'
);

const EN = shippedCoreBundle('en').core!;
const ORGANIZATIONS = [
  { id: 'org-1', name: 'Acme' },
  { id: 'org-300', name: 'Zenith' },
  { id: 'org-301', name: 'Zephyr' },
];
const RULE = {
  id: 'r1',
  name: 'Key accounts',
  description: null,
  definition: {
    kind: 'group',
    op: 'AND',
    children: [
      { kind: 'condition', field: { kind: 'builtin', key: 'organization' }, op: 'in', values: ['org-300'] },
      { kind: 'condition', field: { kind: 'builtin', key: 'customerGroup' }, op: 'in', values: ['typed-by-hand'] },
    ],
  },
};

/** The first page holds Acme only; the others are reached by a search or by id. */
function organizations(path: string): unknown[] {
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  const ids = query.get('ids')?.split(',');
  const search = query.get('search')?.toLowerCase();
  if (ids) return ORGANIZATIONS.filter((o) => ids.includes(o.id));
  if (search) return ORGANIZATIONS.filter((o) => o.name.toLowerCase().includes(search));
  return ORGANIZATIONS.slice(0, 1);
}

async function edit(): Promise<HTMLElement[]> {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <PromotionRulesPage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }) },
    ),
    { core: EN },
  );
  await userEvent.click(await screen.findByRole('button', { name: EN['common.action.edit']! }));
  return screen.findAllByRole('button', { name: EN['ruleBuilder.values.label']! });
}

beforeEach(() => {
  put.mockReset();
  put.mockResolvedValue({ data: RULE });
  get.mockReset();
  get.mockImplementation(async (path) => {
    if (path.endsWith('/promotion-rules')) return { data: [RULE] };
    if (path.includes('/organizations')) return { data: { items: organizations(path) } };
    if (path.endsWith('/customer-groups')) return { data: { items: [{ id: 'g1', code: 'vip', name: 'VIP' }] } };
    return { data: { items: [] } };
  });
});

describe('PromotionRulesPage — the values of a condition', () => {
  it('names a stored organization that the first page does not hold', async () => {
    const [organization] = await edit();
    await waitFor(() => expect(organization!.textContent).toBe('Zenith'));
  });

  it('picks an organization found by a search, and keeps the others', async () => {
    const [organization] = await edit();
    await userEvent.click(organization!);
    await userEvent.type(screen.getByRole('textbox', { name: EN['ruleBuilder.values.search']! }), 'zeph');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Zephyr' }));
    await userEvent.click(screen.getByRole('button', { name: EN['common.action.save']! }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const { definition } = put.mock.calls[0]![1] as { definition: typeof RULE.definition };
    expect(definition.children.map((child) => child.values)).toEqual([['org-300', 'org-301'], ['typed-by-hand']]);
  });

  it('says how many values are chosen when there is more than one', async () => {
    const [organization] = await edit();
    await userEvent.click(organization!);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Acme' }));
    expect(organization!.textContent).toBe(EN['ruleBuilder.values.selected']!.replace('{count}', '2'));
  });

  it('names a value of another list that was typed by hand, and lets it be taken off', async () => {
    const group = (await edit())[1]!;
    expect(group.textContent).toBe(EN['ruleBuilder.values.unlisted']);
    await userEvent.click(group);
    await userEvent.click(screen.getByRole('checkbox', { name: /typed-by-hand/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'VIP' }));
    expect(group.textContent).toBe('VIP');
  });
});
