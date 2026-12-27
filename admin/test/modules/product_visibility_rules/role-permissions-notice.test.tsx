import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import type { ProductVisibilityOverviewResponse } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';
import AdminRolesPage from '../../../../packages/modules/admin_users/src/admin/pages/AdminRolesPage';

/**
 * Issue #3238 — an unmapped role holding `rfqs:read` or `rfqs:handle` sees no products while
 * product visibility rules are on (`PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS`). The role editor
 * says so beside the permissions the moment either code is ticked, through the
 * `admin_users.roles.editor.permissions` zone `product_visibility_rules` contributes — for a saved
 * role and for one not yet created. Module off ⇒ nothing.
 *
 * Strings are asserted as their keys (an empty bundle renders `scope.key`).
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const NOTICE = 'product_visibility_rules.roleZone.permissionsNotice';

const CLERK = {
  id: '00000000-0000-4000-8000-0000000000a5',
  code: 'clerk',
  name: 'Clerk',
  permissions: ['catalog:read'],
  requiresTwoFactor: false,
  updatedAt: '2026-11-07T00:00:00.000Z',
};
const REP = { ...CLERK, id: '00000000-0000-4000-8000-0000000000a6', code: 'rep', name: 'Sales rep', permissions: ['rfqs:handle'] };

const PERMISSIONS = [
  { code: 'catalog:read', module: 'catalog', label: 'View catalog', owners: ['catalog'] },
  { code: 'rfqs:handle', module: 'quote_requests', label: 'Handle quote requests', owners: ['quote_requests'] },
  { code: 'rfqs:read', module: 'quote_requests', label: 'View quote requests', owners: ['quote_requests'] },
];

const OVERVIEW: ProductVisibilityOverviewResponse = {
  currencies: [],
  categories: [],
  roles: [
    { roleId: CLERK.id, code: CLERK.code, name: CLERK.name, effect: 'unrestricted', handlesQuoteRequests: false, warnings: [] },
    { roleId: REP.id, code: REP.code, name: REP.name, effect: 'sees_no_products', handlesQuoteRequests: true, warnings: [] },
  ],
  productRules: [],
  websiteRuleAttachments: [],
};

function mockApi(): void {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/admin-roles') return { data: [CLERK, REP] } as never;
    if (url === '/api/v1/admin/permissions') return { data: PERMISSIONS } as never;
    if (url === '/api/v1/admin/product-visibility/overview') return { data: OVERVIEW } as never;
    throw new Error(`unexpected GET ${url}`);
  });
}

function render(present: boolean) {
  return renderWithI18n(
    withSession(
      <MemoryRouter>
        <AdminRolesPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence(
          present
            ? { present: ['admin_users', 'product_visibility_rules'] }
            : { present: ['admin_users'], absent: ['product_visibility_rules'] },
        ),
        contributions: MODULE_ADMIN_CONTRIBUTIONS,
      },
    ),
  );
}

async function openRole(code: string): Promise<void> {
  fireEvent.click(await screen.findByText(code));
  await screen.findByRole('button', { name: /adminRoles\.save$/ });
}

/** Opens the quote request group, which starts collapsed while none of its codes is ticked. */
function openQuoteGroup(): void {
  const toggle = screen.queryByRole('button', { name: /quote_requests|Quote requests/ });
  if (toggle?.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}

function tick(label: string): void {
  openQuoteGroup();
  fireEvent.click(screen.getByRole('checkbox', { name: label }));
}

describe('AdminRolesPage — the product visibility notice beside the permissions (issue #3238)', () => {
  beforeEach(() => mockApi());
  afterEach(() => {
    cleanup();
    vi.mocked(apiClient.get).mockReset();
  });

  it('says it for a saved role holding rfqs:handle', async () => {
    render(true);
    await openRole('rep');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  });

  it('says nothing for a role holding neither code, and says it once rfqs:read is ticked', async () => {
    render(true);
    await openRole('clerk');
    expect(screen.queryByText(NOTICE)).toBeNull();
    tick('View quote requests');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    tick('View quote requests');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('says it for a role not yet created once rfqs:handle is ticked', async () => {
    render(true);
    fireEvent.click(await screen.findByRole('button', { name: /adminRoles\.newRole$/ }));
    await screen.findByRole('button', { name: /adminRoles\.save$/ });
    expect(screen.queryByText(NOTICE)).toBeNull();
    tick('Handle quote requests');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  });

  it('says nothing while the module is off', async () => {
    render(false);
    await openRole('rep');
    await screen.findByRole('checkbox', { name: 'Handle quote requests' });
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});
