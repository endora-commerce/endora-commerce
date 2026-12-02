import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AdminJoinRequestView, JoinRequestPlacementList } from '@endora-commerce/contracts';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * `specs/191-membership-join-requests/` T071 (FR-070 – FR-074, FR-107;
 * `contracts/admin-api.md` §3 – §4) — the operator's queue at
 * `/organizations/join-requests`:
 *
 * - the queue renders its enum labels in Polish, never a raw value;
 * - the approve dialog preselects *Member*; the *Place in* combobox is absent
 *   for one placement and present for several, and choosing a branch
 *   re-fills the roles with that branch's *Member* selected;
 * - a refusal keeps the dialog open and reloads the placements;
 * - `?request=<id>` (the bell's link) opens the request's detail;
 * - the route, the sidebar entry and the palette action, under their codes.
 */
const getSpy = vi.fn();
const postSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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

const { OrganizationJoinRequestsPage } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationJoinRequestsPage');
const { contributions } = await import('../../../../packages/modules/organizations/src/admin/index');
const { manifest } = await import('../../../../packages/modules/organizations/src/manifest');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const EN = read('../packages/modules/organizations/i18n/en.json');
const PL = read('../packages/modules/organizations/i18n/pl.json');
const CORE = read('../packages/modules/_i18n/i18n/en.json');
const CORE_PL = read('../packages/modules/_i18n/i18n/pl.json');

const REQUEST = '00000000-0000-4000-8000-000000000191';
const COMPANY = '00000000-0000-4000-8000-000000000c01';
const BRANCH = '00000000-0000-4000-8000-000000000c02';
const role = (id: string, kind: 'administrator' | 'member' | 'custom', name: string) => ({ id, kind, name });

function request(overrides: Partial<AdminJoinRequestView> = {}): AdminJoinRequestView {
  return {
    id: REQUEST,
    state: 'pending',
    registrant: { customerAccountId: '00000000-0000-4000-8000-000000000a01', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
    requestedName: 'Acme',
    note: 'I run the Gdańsk office',
    createdAt: '2026-11-30T10:00:00.000Z',
    submittedAt: '2026-11-30T10:05:00.000Z',
    expiresAt: '2026-12-14T10:00:00.000Z',
    decidedAt: null,
    decidedByKind: null,
    placement: null,
    grantedRole: null,
    version: 2,
    organization: { id: COMPANY, name: 'Acme S.A.', status: 'active' },
    routing: 'operator',
    operatorReason: 'no_active_administrator',
    origin: 'registration',
    salesChannelId: null,
    ...overrides,
  };
}

const COMPANY_ITEM = {
  organizationId: COMPANY,
  name: 'Acme S.A.',
  isTarget: true,
  parentOrganizationId: null,
  depth: 0,
  roles: [role('00000000-0000-4000-8000-0000000000a1', 'administrator', 'Administrator'), role('00000000-0000-4000-8000-0000000000a2', 'member', 'Member')],
  defaultOrganizationRoleId: '00000000-0000-4000-8000-0000000000a2',
};
const BRANCH_ITEM = {
  organizationId: BRANCH,
  name: 'Acme North',
  isTarget: false,
  parentOrganizationId: COMPANY,
  depth: 1,
  roles: [role('00000000-0000-4000-8000-0000000000b2', 'member', 'Member'), role('00000000-0000-4000-8000-0000000000b3', 'custom', 'Buyer')],
  defaultOrganizationRoleId: '00000000-0000-4000-8000-0000000000b2',
};
const ONE: JoinRequestPlacementList = { items: [COMPANY_ITEM], total: 1 };
const SEVERAL: JoinRequestPlacementList = { items: [COMPANY_ITEM, BRANCH_ITEM], total: 2 };

function routeGets(placements: JoinRequestPlacementList, rows: AdminJoinRequestView[] = [request()]): void {
  getSpy.mockImplementation(async (path: string) => {
    if (path.includes('/placements')) return { data: placements };
    if (path.startsWith(`/api/v1/admin/organization-join-requests/${REQUEST}`)) return { data: rows[0] };
    return { data: rows, meta: { page: 1, pageSize: 20, total: rows.length } };
  });
}

function render(path = '/organizations/join-requests', options: { language?: 'en' | 'pl'; permissions?: string[] } = {}) {
  const language = options.language ?? 'en';
  return renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/organizations/join-requests" element={<OrganizationJoinRequestsPage />} />
            <Route path="/organizations/:id" element={<p>organization page</p>} />
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      {
        session: adminSession({ permissions: options.permissions ?? ['*'] }),
        presence: modulePresence({ present: ['organizations'] }),
        contributions: [],
      },
    ),
    language === 'pl' ? { core: CORE_PL, organizations: PL } : { core: CORE, organizations: EN },
    { language },
  );
}

async function openApprove(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${EN['joinRequests.action.approve']!}`) }));
  return screen.findByRole('dialog', { name: new RegExp(EN['joinRequests.approve.title']!.replace('{name}', 'Anna Nowak')) });
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('the operator’s join-request queue (T071)', () => {
  it('lists pending requests oldest first and labels every enum, in Polish', async () => {
    routeGets(ONE);
    render('/organizations/join-requests', { language: 'pl' });
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/organization-join-requests?state=pending&sort=createdAt'));
    expect((await screen.findAllByText('Anna Nowak')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(PL['joinRequests.routing.operator']!).length).toBeGreaterThan(0);
    expect(screen.getAllByText(PL['joinRequests.state.pending']!).length).toBeGreaterThan(0);
    for (const raw of ['operator', 'pending', 'no_active_administrator', 'organization_administrators']) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('says so when nothing waits', async () => {
    routeGets(ONE, []);
    render();
    expect(await screen.findByText(EN['joinRequests.list.empty.title']!)).toBeInTheDocument();
  });

  it('one placement: no Place in combobox, Member preselected', async () => {
    routeGets(ONE);
    render();
    const dialog = await openApprove();
    await waitFor(() => expect(within(dialog).getByLabelText(EN['joinRequests.approve.role.label']!.replace('{name}', 'Acme S.A.'))).toBeInTheDocument());
    expect(within(dialog).queryByRole('combobox', { name: EN['joinRequests.approve.placement.label']! })).toBeNull();
    expect((within(dialog).getByLabelText(EN['joinRequests.approve.role.label']!.replace('{name}', 'Acme S.A.')) as HTMLSelectElement).value).toBe(
      '00000000-0000-4000-8000-0000000000a2',
    );
  });

  it('several placements: the combobox offers the company first, and a branch re-fills the roles', async () => {
    routeGets(SEVERAL);
    postSpy.mockResolvedValue({ data: request({ state: 'approved' }) });
    render();
    const dialog = await openApprove();
    const combobox = await within(dialog).findByRole('combobox', { name: EN['joinRequests.approve.placement.label']! });
    fireEvent.focus(combobox);
    fireEvent.change(combobox, { target: { value: '' } });
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options[0]).toHaveTextContent(EN['joinRequests.approve.placement.thisCompany']!.replace('{name}', 'Acme S.A.'));
    fireEvent.click(options.find((o) => o.textContent?.includes('Acme North'))!);
    const roles = (await within(dialog).findByLabelText(EN['joinRequests.approve.role.label']!.replace('{name}', 'Acme North'))) as HTMLSelectElement;
    expect([...roles.options].map((o) => o.textContent)).toEqual(['Member', 'Buyer']);
    expect(roles.value).toBe('00000000-0000-4000-8000-0000000000b2');

    fireEvent.click(within(dialog).getByRole('button', { name: EN['joinRequests.approve.confirm']! }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(`/api/v1/admin/organization-join-requests/${REQUEST}/approve`, {
        expectedVersion: 2,
        placementOrganizationId: BRANCH,
        organizationRoleId: '00000000-0000-4000-8000-0000000000b2',
      }),
    );
  });

  it('a refusal keeps the dialog open and reloads the placements', async () => {
    routeGets(SEVERAL);
    const { ApiError } = await import('@endora-commerce/admin-kit/lib');
    postSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE',
          message: 'This request cannot be approved.',
          details: [{ path: 'request', issue: 'placement_not_active' }],
        },
      } as never),
    );
    render();
    const dialog = await openApprove();
    await within(dialog).findByRole('combobox', { name: EN['joinRequests.approve.placement.label']! });
    const placementReads = (): number => getSpy.mock.calls.filter(([path]) => String(path).includes('/placements')).length;
    const before = placementReads();
    fireEvent.click(within(dialog).getByRole('button', { name: EN['joinRequests.approve.confirm']! }));
    expect(await within(dialog).findByText(EN['joinRequests.approve.refusal.placementUnavailable']!)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: new RegExp(EN['joinRequests.approve.title']!.replace('{name}', 'Anna Nowak')) })).toBeInTheDocument();
    await waitFor(() => expect(placementReads()).toBeGreaterThan(before));
  });

  it('?request=<id> opens the request’s detail, with Placed in for an approved one', async () => {
    routeGets(ONE, [
      request({
        state: 'approved',
        placement: { isTarget: false, organization: { id: BRANCH, name: 'Acme North' } },
        grantedRole: role('00000000-0000-4000-8000-0000000000b2', 'member', 'Member'),
        decidedByKind: 'operator',
        decidedAt: '2026-12-01T10:00:00.000Z',
      }),
    ]);
    render(`/organizations/join-requests?request=${REQUEST}`);
    const detail = await screen.findByRole('dialog', { name: new RegExp(EN['joinRequests.detail.title']!) });
    expect(within(detail).getByText(EN['joinRequests.detail.placedIn']!)).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: 'Acme North' })).toHaveAttribute('href', `/organizations/${BRANCH}`);
    expect(within(detail).getByText(EN['joinRequests.decidedBy.operator']!)).toBeInTheDocument();
  });

  it('offers no decision to a read-only operator', async () => {
    routeGets(ONE);
    render('/organizations/join-requests', { permissions: ['customers:read', 'organizations:read-join-requests'] });
    expect((await screen.findAllByText('Anna Nowak')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: new RegExp(`^${EN['joinRequests.action.approve']!}`) })).toBeNull();
  });

  it('has no axe violations', async () => {
    routeGets(ONE);
    const { container } = render();
    await screen.findAllByText('Anna Nowak');
    await expectNoAxeViolations(container);
  });
});

describe('the queue’s admin surfaces (T073)', () => {
  it('declares the route ahead of /:id and a sidebar entry under the read code', () => {
    const paths = contributions.routes!.map((r) => r.path);
    expect(paths.indexOf('/organizations/join-requests')).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf('/organizations/join-requests')).toBeLessThan(paths.indexOf('/organizations/:id'));
    expect(contributions.routes!.find((r) => r.path === '/organizations/join-requests')!.requiredPermission).toBe('organizations:read-join-requests');
    const nav = contributions.nav!.find((n) => n.to === '/organizations/join-requests')!;
    expect(nav).toMatchObject({ requiredPermission: 'organizations:read-join-requests', section: 'customers' });
    expect(EN[nav.labelKey]).toBe('Join requests');
    expect(PL[nav.labelKey]).toBe('Prośby o dołączenie');
  });

  it('declares the palette action under the code the queue enforces, labelled in both languages', () => {
    const action = manifest.actions!.find((a) => a.id === 'open-organization-join-requests')!;
    expect(action).toMatchObject({
      icon: 'UserPlus',
      targetRoute: '/organizations/join-requests',
      requiredPermission: 'organizations:read-join-requests',
      keywordsKey: 'actions.openOrganizationJoinRequests.keywords',
      weight: 170,
    });
    for (const bundle of [EN, PL]) {
      expect(bundle[action.labelKey]).toBeTruthy();
      expect(bundle[action.descriptionKey!]).toBeTruthy();
      expect(bundle['actions.openOrganizationJoinRequests.keywords']).toBeTruthy();
    }
    expect(PL['actions.openOrganizationJoinRequests.keywords']).toContain('NIP');
  });

  it('ships every joinRequests string in Polish as well as English', () => {
    const keys = Object.keys(EN).filter((key) => key.startsWith('joinRequests.'));
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((key) => !PL[key])).toEqual([]);
  });
});
