import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { ImmediateBadge } from '@endora-commerce/admin-kit/components';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import type { AdminModulePresenceResponse } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * `organization.detail.tabs` — the tabs other modules add to the organization detail's strip
 * (`specs/197-universal-record-tabs/`, WP-5: RT10 – RT14, FR-010 – FR-014, FR-012, FR-020, FR-027;
 * User Stories 1 and 2).
 *
 * `organizations` enumerates the zone with `useRecordTabZone`, splices the contributed run after
 * its last tab (Sales, or Tax when Sales is not offered), and selects a tab from `?tab=<id>`, with
 * Overview as the bare address. It names no contributor: the contributor here is a test-only
 * module, `test_probe`, present only in this file. A contributed panel is layer 1: its writes are
 * immediate and the page's one Save does not count them (FR-012).
 */

const getSpy = vi.fn();
const patchSpy = vi.fn();
const putSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { OrganizationDetail } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationDetail');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const orgEn = read('../packages/modules/organizations/i18n/en.json');
const T = (key: string): string => {
  const value = orgEn[key];
  if (value === undefined) throw new Error(`missing organizations key ${key}`);
  return value;
};

const ORG_ID = '00000000-0000-4000-8000-000000002265';
const ORG_URL = `/api/v1/admin/organizations/${ORG_ID}`;
const VISITS_URL = `/api/v1/admin/test-probe/organizations/${ORG_ID}/visits`;

const PROBE = 'test_probe';

interface ProbeProps {
  readonly organizationId: string;
}

/** A layer-1 panel: one immediate write through a route of its own module, badged so. */
function ProbePanel({ organizationId }: ProbeProps): ReactNode {
  const [recorded, setRecorded] = useState(false);
  return (
    <EditorSection title="Visits" action={<ImmediateBadge />}>
      <p>{`probe panel for ${organizationId}`}</p>
      <button
        type="button"
        onClick={(): void => {
          void apiClient.post(VISITS_URL, { note: 'Called in' }).then(() => setRecorded(true));
        }}
      >
        Record a visit
      </button>
      {recorded ? <p role="status">Visit recorded</p> : null}
    </EditorSection>
  );
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

/** The test-only contributor's tabs, each behind a permission of its own. */
const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Visits (100) is drawn before Logistics (200).
    recordTabComponent('organization.detail.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.logistics', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('organization.detail.tabs', panelModule, {
      tab: { id: 'test_probe.visits', labelKey: 'recordTab.visits' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // Two of the host's own ids: never drawn, the host's tab wins.
    recordTabComponent('organization.detail.tabs', panelModule, {
      tab: { id: 'overview', labelKey: 'recordTab.reserved' },
      weight: 300,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('organization.detail.tabs', panelModule, {
      tab: { id: 'sales', labelKey: 'recordTab.reserved' },
      weight: 310,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Logistics' id: the earlier (lighter) one wins.
    recordTabComponent('organization.detail.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.duplicate' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

type Registry = readonly { moduleId: string; contributions: AdminContributions }[];
const REGISTRY: Registry = [{ moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS }];

const bundle = {
  core: coreEn,
  organizations: orgEn,
  [PROBE]: {
    'recordTab.logistics': 'Logistics',
    'recordTab.visits': 'Visits',
    'recordTab.reserved': 'Reserved probe',
    'recordTab.duplicate': 'Duplicate probe',
    'recordTab.countLabel': '{label}, shipments: {count}',
  },
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="navigation">{type}</output>
      <output data-testid="state">{JSON.stringify(location.state ?? null)}</output>
    </>
  );
}

type Axis = 'platform' | 'operator';

/** The presence projection, with `test_probe` present, or off on one axis. */
function presence(off?: Axis): AdminModulePresenceResponse {
  const base = modulePresence({ present: [...everyDeclaredModule(), PROBE] });
  if (off === undefined) return base;
  return {
    ...base,
    modules: base.modules.map((row) =>
      row.id !== PROBE
        ? row
        : off === 'platform'
          ? { ...row, present: false, platformState: 'disabled', activated: true }
          : { ...row, present: false, platformState: 'installed', activated: false },
    ),
  };
}

function renderDetail(
  options: {
    query?: string;
    permissions?: readonly string[];
    off?: Axis;
    registry?: Registry;
    state?: unknown;
  } = {},
): void {
  renderWithSession(
    <MemoryRouter
      initialEntries={[
        {
          pathname: `/organizations/${ORG_ID}`,
          search: options.query ? `?${options.query}` : '',
          state: options.state ?? null,
        },
      ]}
    >
      <Routes>
        <Route
          path="/organizations/:id"
          element={
            <>
              <OrganizationDetail />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: [...(options.permissions ?? ['*'])] }),
      presence: presence(options.off),
      contributions: [...(options.registry ?? REGISTRY)],
      bundle,
    },
  );
}

function company(): Record<string, unknown> {
  return {
    id: ORG_ID,
    name: 'Acme',
    legalName: null,
    taxId: 'PL1234567890',
    status: 'active',
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: 'ul. Długa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
    orderConfirmationEmails: [],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    customFieldValues: {},
    parentId: null,
    members: [],
    version: 1,
    updatedAt: '2026-05-01T09:00:00.000Z',
  };
}

async function strip(): Promise<HTMLElement[]> {
  const list = await screen.findByRole('tablist', { name: T('detail.tabs.label') });
  return within(list).getAllByRole('tab');
}
const tabNames = (): string[] =>
  within(screen.getByRole('tablist', { name: T('detail.tabs.label') }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent?.trim() ?? '');
const selected = (): HTMLElement =>
  within(screen.getByRole('tablist', { name: T('detail.tabs.label') }))
    .getAllByRole('tab')
    .find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');

const SAVE = /^Save( \d+ changes?)?$|^Saving…$/;

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === ORG_URL) return { data: company() };
    if (url === `${ORG_URL}/restrictions`) {
      return { data: { organizationId: ORG_ID, paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 } };
    }
    if (url.startsWith('/api/v1/admin/warehouses')) return { items: [] };
    const channels = organizationSalesChannelsAnswer(url);
    if (channels) return channels;
    return { data: [], items: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  patchSpy.mockReset();
  putSpy.mockReset();
  postSpy.mockReset().mockResolvedValue({ data: {} });
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('OrganizationDetail — the organization.detail.tabs zone (spec 197 WP-5)', () => {
  it('splices the contributed run after Sales, ordered by weight, with its count and accessible name', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([
      T('detail.tabs.overview'),
      T('detail.tabs.members'),
      T('detail.tabs.commerce'),
      T('detail.tabs.tax'),
      T('detail.tabs.sales'),
      'Visits',
      'Logistics 3',
    ]);
    expect(counter).toHaveBeenCalledWith({ organizationId: ORG_ID }, expect.any(AbortSignal));
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('puts the run after Tax when Sales is not offered', async () => {
    renderDetail({ permissions: ['customers:read', 'customers:manage', 'test_probe:read'] });
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([
      T('detail.tabs.overview'),
      T('detail.tabs.members'),
      T('detail.tabs.commerce'),
      T('detail.tabs.tax'),
      'Visits',
      'Logistics 3',
    ]);
  });

  it('draws neither a reserved id nor a duplicate id', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === T('detail.tabs.overview'))).toHaveLength(1);
    expect(names.filter((name) => name === T('detail.tabs.sales'))).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderDetail({ query: 'tab=test_probe.visits' });
    await strip();
    const button = await screen.findByRole('tab', { name: 'Visits' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${ORG_ID}`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The host's own tabs carry none.
    expect(screen.getByRole('tab', { name: T('detail.tabs.overview') })).not.toHaveAttribute('data-module');
  });

  it('selects it from ?tab=<id> on first paint and hides every host tab body', async () => {
    renderDetail({ query: 'tab=test_probe.visits' });
    await strip();
    expect(selected().textContent?.trim()).toBe('Visits');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${ORG_ID}`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
    for (const id of ['overview', 'members', 'commerce', 'tax', 'sales']) {
      expect(panel.querySelector(`[data-org-tab="${id}"]`)).toHaveAttribute('hidden');
    }
    expect(search().get('tab')).toBe('test_probe.visits');
  });

  it('opens a contributed tab on select, replacing the address, and Overview again at the bare address', async () => {
    renderDetail({ query: 'tab=tax' });
    await strip();
    fireEvent.click(await screen.findByRole('tab', { name: 'Visits' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.visits'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${ORG_ID}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: T('detail.tabs.overview') }));
    await waitFor(() => expect(address()).toBe(`/organizations/${ORG_ID}`));
    expect(screen.queryByText(`probe panel for ${ORG_ID}`)).toBeNull();
  });

  it('keeps the other parameters and the navigation state when a tab is selected', async () => {
    const returnTo = '/organizations?page=2';
    const state = { from: 'organizations-list' };
    renderDetail({ query: `returnTo=${encodeURIComponent(returnTo)}`, state });
    await strip();
    fireEvent.click(await screen.findByRole('tab', { name: 'Visits' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.visits'));
    expect(search().get('returnTo')).toBe(returnTo);
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    fireEvent.click(screen.getByRole('tab', { name: T('detail.tabs.overview') }));
    await waitFor(() => expect(search().get('tab')).toBeNull());
    expect(search().get('returnTo')).toBe(returnTo);
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['customers:read', 'customers:manage', 'organizations:assign-sales-rep'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Overview, when its module is %s', async (_case, hidden) => {
    renderDetail({ query: 'tab=test_probe.visits', ...hidden });
    await strip();
    expect(selected().textContent?.trim()).toBe(T('detail.tabs.overview'));
    expect(tabNames().some((name) => ['Visits', 'Logistics'].some((label) => name.startsWith(label)))).toBe(false);
    expect(search().get('tab')).toBe('test_probe.visits');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    const tabs = await strip();
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      T('detail.tabs.overview'),
      T('detail.tabs.members'),
      T('detail.tabs.commerce'),
      T('detail.tabs.tax'),
      T('detail.tabs.sales'),
    ]);
  });

  it('leaves the page Save count at 0 when a contributed panel writes immediately (FR-012)', async () => {
    renderDetail({ query: 'tab=test_probe.visits' });
    await strip();
    const panel = screen.getByRole('tabpanel');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Record a visit' }));
    expect(await within(panel).findByText('Visit recorded')).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledWith(VISITS_URL, { note: 'Called in' });
    // The write went out at once, and the page's one Save holds nothing of it.
    expect(screen.getByRole('button', { name: SAVE })).toHaveAccessibleName('Save');
    expect(screen.getAllByRole('button', { name: SAVE })).toHaveLength(1);
    expect(patchSpy).not.toHaveBeenCalled();
    for (const tab of await strip()) expect(tab).not.toHaveAccessibleName(new RegExp(T('detail.tabs.unsaved')));
  });

  it('calls the hook once, names no contributor, and offers no contributed tab on the create form (FR-015, FR-016)', () => {
    const pages = resolve(process.cwd(), '../packages/modules/organizations/src/admin/pages');
    const detail = readFileSync(resolve(pages, 'OrganizationDetail.tsx'), 'utf8');
    expect(detail.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(detail).toContain("useRecordTabZone('organization.detail.tabs'");
    expect(detail).not.toMatch(/test_probe/);
    const create = readFileSync(resolve(pages, 'OrganizationCreate.tsx'), 'utf8');
    expect(create).not.toMatch(/useRecordTabZone|organization\.detail\.tabs/);
  });
});
