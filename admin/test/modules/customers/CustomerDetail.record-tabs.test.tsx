import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import type { AdminModulePresenceResponse, AdminZoneContribution, AdminZoneProps } from '@endora-commerce/contracts';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * `customer.detail.tabs` — the tabs other modules add to the customer detail's strip
 * (`specs/197-universal-record-tabs/`, WP-6, T050: RT10 – RT14, FR-010 – FR-014, FR-020, FR-027;
 * User Stories 1 and 2).
 *
 * `customers` enumerates the zone with `useRecordTabZone`, splices the contributed run between
 * Profile and Activity (Activity, the audit trail, stays last; RT11), and selects a tab from
 * `?tab=<id>`, Profile being the bare address. Profile stays mounted, hidden, while a contributed
 * tab is open, as it does for Activity: its panels are participants of the page Save. The page
 * names no contributor: the contributor here is a test-only module, `test_probe`, present only in
 * this file.
 */

installOffsetParentShim();

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn().mockResolvedValue({ data: {} }),
      put: vi.fn().mockResolvedValue({ data: {} }),
      patch: vi.fn().mockResolvedValue({ data: {} }),
      delete: vi.fn().mockResolvedValue({ data: {} }),
    },
  };
});

const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/customers/i18n/en.json');
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const T = (key: string): string => {
  const value = en[key];
  if (value === undefined) throw new Error(`missing customers key ${key}`);
  return value;
};

const CUSTOMER_ID = '00000000-0000-4000-8000-000000000197';
const DETAIL_URL = `/api/v1/admin/customers/${CUSTOMER_ID}`;
const PROBE = 'test_probe';
const DEFAULTS_MODULE = 'test_defaults';

function customer(): Record<string, unknown> {
  return {
    id: CUSTOMER_ID,
    email: 'ola@buyer.test',
    firstName: 'Ola',
    lastName: 'Kowal',
    organizationId: null,
    organizationName: null,
    customerGroupId: null,
    customerGroupName: null,
    blocked: false,
    deleted: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastLoginAt: null,
    preferredLanguage: null,
    block: null,
    deletion: null,
    customFieldValues: {},
  };
}

// --- The test-only contributor of `customer.detail.tabs` ------------------------------------

interface ProbeProps {
  readonly customerId: string;
}

function ProbePanel({ customerId }: ProbeProps): ReactNode {
  return <p>{`probe panel for ${customerId}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Loyalty (100) is drawn before Credit (200).
    recordTabComponent('customer.detail.tabs', panelModule, {
      tab: { id: 'test_probe.credit', labelKey: 'recordTab.credit', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('customer.detail.tabs', panelModule, {
      tab: { id: 'test_probe.loyalty', labelKey: 'recordTab.loyalty' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // The host's own tab ids: never drawn.
    recordTabComponent('customer.detail.tabs', panelModule, {
      tab: { id: 'profile', labelKey: 'recordTab.reserved' },
      weight: 300,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('customer.detail.tabs', panelModule, {
      tab: { id: 'activity', labelKey: 'recordTab.reserved' },
      weight: 310,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Credit's id: the earlier (lighter) one wins.
    recordTabComponent('customer.detail.tabs', panelModule, {
      tab: { id: 'test_probe.credit', labelKey: 'recordTab.duplicate' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

const PROBE_BUNDLE = {
  'recordTab.credit': 'Credit',
  'recordTab.loyalty': 'Loyalty',
  'recordTab.reserved': 'Reserved probe',
  'recordTab.duplicate': 'Duplicate probe',
  'recordTab.countLabel': '{label}, open invoices: {count}',
};

// --- A test-only participant of `customer.detail.after`, so Profile's kept draft is observable ---

const handlers: SaveParticipantHandlers<{ value: string }> = {
  changeCount: (draft, baseline) => (draft.value === baseline.value ? 0 : 1),
  validate: async () => ({ fields: {} }),
  save: async (draft) => draft,
};
const LOADED = { value: 'a' };
function DefaultsPanel(props: AdminZoneProps<'customer.detail.after'>): ReactElement {
  const participant = useSaveParticipant(
    props.saveSession,
    { key: 'ordering-defaults', label: 'Ordering defaults', writable: true, loaded: LOADED },
    handlers,
  );
  return (
    <label>
      Ordering defaults
      <input
        value={participant.draft?.value ?? ''}
        onChange={(event): void => participant.setDraft({ value: event.target.value })}
      />
    </label>
  );
}
const DEFAULTS: AdminZoneContribution = {
  zone: 'customer.detail.after',
  weight: 100,
  component: () => Promise.resolve({ default: DefaultsPanel }),
};

const REGISTRY = [
  { moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS },
  { moduleId: DEFAULTS_MODULE, contributions: { zones: [DEFAULTS] } },
];

// --- Rendering ------------------------------------------------------------------------------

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
  const base = modulePresence({ present: ['customers', PROBE, DEFAULTS_MODULE] });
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
    registry?: typeof REGISTRY | [];
    state?: unknown;
  } = {},
): void {
  const query = options.query === undefined ? '' : `?${options.query}`;
  renderWithSession(
    <MemoryRouter
      initialEntries={[{ pathname: `/customers/${CUSTOMER_ID}`, search: query, state: options.state ?? null }]}
    >
      <Routes>
        <Route
          path="/customers/:id"
          element={
            <>
              <CustomerDetail />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({
        permissions: options.permissions ?? ['customers:read', 'customers:manage', 'test_probe:read'],
      }),
      presence: presence(options.off),
      contributions: options.registry ?? REGISTRY,
      bundle: { customers: en, core: coreEn, [PROBE]: PROBE_BUNDLE },
    },
  );
}

const strip = (): Promise<HTMLElement> => screen.findByRole('tablist', { name: T('detail.tabs.label') });
const tabs = (): HTMLElement[] => within(screen.getByRole('tablist')).getAllByRole('tab');
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const selected = (): HTMLElement => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === DETAIL_URL) return { data: customer() };
    if (url === `${DETAIL_URL}/addresses`) return { data: { organization: [], personal: [] } };
    if (url === `${DETAIL_URL}/carts`) return { data: { current: null, abandoned: [] } };
    return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('CustomerDetail — the customer.detail.tabs zone (spec 197 WP-6)', () => {
  it('splices the contributed run between Profile and Activity, ordered by weight, with its count', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Credit, open invoices: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([T('detail.tabs.profile'), 'Loyalty', 'Credit 3', T('detail.tabs.activity')]);
    expect(counter).toHaveBeenCalledWith({ customerId: CUSTOMER_ID }, expect.any(AbortSignal));
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws neither a reserved id (Profile, Activity) nor a duplicate id', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Credit, open invoices: 3' })).toBeInTheDocument());
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === T('detail.tabs.profile'))).toHaveLength(1);
    expect(names.filter((name) => name === T('detail.tabs.activity'))).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderDetail({ query: 'tab=test_probe.loyalty' });
    await strip();
    const button = await screen.findByRole('tab', { name: 'Loyalty' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${CUSTOMER_ID}`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The host's own tabs carry none.
    expect(screen.getByRole('tab', { name: T('detail.tabs.profile') })).not.toHaveAttribute('data-module');
    expect(screen.getByRole('tab', { name: T('detail.tabs.activity') })).not.toHaveAttribute('data-module');
  });

  it('selects it from ?tab=<id> on first paint', async () => {
    renderDetail({ query: 'tab=test_probe.loyalty' });
    await strip();
    expect(selected().textContent).toBe('Loyalty');
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${CUSTOMER_ID}`)).toBeInTheDocument();
    expect(search().get('tab')).toBe('test_probe.loyalty');
  });

  it('opens a contributed tab on select, replacing the address, and back to Profile at the bare address', async () => {
    renderDetail({ query: 'tab=activity&from=list' });
    await strip();
    fireEvent.click(await screen.findByRole('tab', { name: 'Loyalty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.loyalty'));
    expect(search().get('from')).toBe('list');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${CUSTOMER_ID}`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);

    fireEvent.click(screen.getByRole('tab', { name: T('detail.tabs.profile') }));
    await waitFor(() => expect(search().has('tab')).toBe(false));
    expect(search().get('from')).toBe('list');
  });

  it('keeps the navigation state when a tab is selected', async () => {
    const state = { from: 'customers-list' };
    renderDetail({ state });
    await strip();
    fireEvent.click(await screen.findByRole('tab', { name: 'Loyalty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.loyalty'));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    fireEvent.click(screen.getByRole('tab', { name: T('detail.tabs.profile') }));
    await waitFor(() => expect(search().has('tab')).toBe(false));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it('keeps Profile mounted, hidden, while a contributed tab is open, so an unsaved draft survives', async () => {
    renderDetail();
    fireEvent.change(await screen.findByLabelText('Ordering defaults'), { target: { value: 'b' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Save/ })).toHaveTextContent('Save 1 change'));

    fireEvent.click(await screen.findByRole('tab', { name: 'Loyalty' }));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${CUSTOMER_ID}`)).toBeInTheDocument();
    // The Profile body is still in the document, hidden, with its draft; the page Save still counts it,
    // and the contributed panel adds nothing to it.
    const input = screen.getByLabelText<HTMLInputElement>('Ordering defaults');
    expect(input.value).toBe('b');
    expect(input.closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /^Save/ })).toHaveTextContent('Save 1 change');
    expect(screen.getByRole('tab', { name: new RegExp(T('detail.tabs.unsaved')) })).toHaveTextContent(
      T('detail.tabs.profile'),
    );

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(T('detail.tabs.profile')) }));
    expect(screen.getByLabelText<HTMLInputElement>('Ordering defaults').value).toBe('b');
    expect(screen.getByLabelText('Ordering defaults').closest('[hidden]')).toBeNull();
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['customers:read', 'customers:manage'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Profile, when its module is %s', async (_case, hidden) => {
    renderDetail({ query: 'tab=test_probe.loyalty', ...hidden });
    await strip();
    expect(selected().textContent).toBe(T('detail.tabs.profile'));
    expect(tabNames()).toEqual([T('detail.tabs.profile'), T('detail.tabs.activity')]);
    expect(search().get('tab')).toBe('test_probe.loyalty');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    await strip();
    expect(tabNames()).toEqual([T('detail.tabs.profile'), T('detail.tabs.activity')]);
    expect(selected().textContent).toBe(T('detail.tabs.profile'));
  });

  it('calls the hook once and names no contributor (FR-016)', () => {
    const page = readFileSync(
      resolve(process.cwd(), '../packages/modules/customers/src/admin/pages/CustomerDetail.tsx'),
      'utf8',
    );
    expect(page.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(page).toContain("useRecordTabZone('customer.detail.tabs'");
    expect(page).not.toMatch(/test_probe/);
  });
});
