import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { apiClient, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { ContributedTabFields } from '@endora-commerce/admin-kit/components';
import type { AdminModulePresenceResponse, AdminZoneContribution, AdminZoneProps, FieldSlotProps } from '@endora-commerce/contracts';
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
const patchSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn().mockResolvedValue({ data: {} }),
      put: (...args: unknown[]) => putSpy(...args),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn().mockResolvedValue({ data: {} }),
    },
  };
});

const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');
const { ApiError } = await import('@endora-commerce/admin-kit/lib');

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
  'recordTab.notes': 'Notes',
  'slot.creditNumber': 'Credit insurance number',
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

type Registry = readonly { moduleId: string; contributions: AdminContributions }[];

const REGISTRY: Registry = [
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
    registry?: Registry;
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
      contributions: [...(options.registry ?? REGISTRY)],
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
    if (url === `${DETAIL_URL}/addresses`) return { data: { organization: [] } };
    if (url === `${DETAIL_URL}/carts`) return { data: { current: null, abandoned: [] } };
    return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  patchSpy.mockReset().mockResolvedValue({ data: {} });
  putSpy.mockReset().mockResolvedValue({ data: {} });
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
    expect(tabNames()).toEqual([T('detail.tabs.profile'), 'Loyalty', 'Credit 3', T('detail.tabs.activity'), T('detail.tabs.history')]);
    expect(counter).toHaveBeenCalledWith(
      { customerId: CUSTOMER_ID, saveSession: { sessionId: expect.any(String) } },
      expect.any(AbortSignal),
    );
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
    expect(tabNames()).toEqual([T('detail.tabs.profile'), T('detail.tabs.activity'), T('detail.tabs.history')]);
    expect(search().get('tab')).toBe('test_probe.loyalty');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    await strip();
    expect(tabNames()).toEqual([T('detail.tabs.profile'), T('detail.tabs.activity'), T('detail.tabs.history')]);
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

// --- Layer 2a: a contributed tab that joins the page's one Save -------------------------------

/**
 * `specs/197-universal-record-tabs/` WP-12, T080 (P2.1, FR-030 – FR-036; User Story 6): the
 * contributor registers one save-session participant, `test_probe:notes`, inside its tab. Its own
 * write is `PUT /probe-notes`; the host part is the customer's custom fields (`PATCH
 * …/custom-fields`). Every write lands in one ordered log.
 *
 * The customer detail has no discard-and-reload — its Save carries no version check and nothing
 * on the page discards every change — so there is no reload key to remount a panel with, and no
 * remount case here (FR-034 holds vacuously).
 */
interface NotesDraft {
  readonly text: string;
}
const NOTES_LOADED: NotesDraft = { text: 'stored' };
const NOTES_URL = '/probe-notes';
const CUSTOM_FIELDS_URL = `${DETAIL_URL}/custom-fields`;
const notes: { invalid: string | null } = { invalid: null };
const NOTES_HANDLERS: SaveParticipantHandlers<NotesDraft> = {
  changeCount: (draft, baseline) => (draft.text === baseline.text ? 0 : 1),
  validate: async () => ({ fields: notes.invalid === null ? {} : { text: notes.invalid } }),
  save: async (draft) => {
    await apiClient.put(NOTES_URL, draft);
    return draft;
  },
};

/** The 2a panel: its value lives in the participant's draft only (FR-033). */
function NotesPanel(props: AdminZoneProps<'customer.detail.tabs'>): ReactNode {
  const part = useSaveParticipant(
    props.saveSession,
    { key: 'notes', label: 'Probe notes', writable: true, loaded: NOTES_LOADED },
    NOTES_HANDLERS,
  );
  const error = part.issues?.fields['text'];
  return (
    <div>
      <label>
        Probe notes
        <input
          value={part.draft?.text ?? ''}
          aria-invalid={error ? true : undefined}
          onChange={(event): void => part.setDraft({ text: event.target.value })}
        />
      </label>
      {error ? <span>{error}</span> : null}
    </div>
  );
}

const SESSION_REGISTRY: Registry = [
  {
    moduleId: PROBE,
    contributions: {
      zones: [
        recordTabComponent('customer.detail.tabs', () => Promise.resolve({ default: NotesPanel }), {
          tab: { id: 'test_probe.notes', labelKey: 'recordTab.notes' },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
      ],
    },
  },
];

const LOYALTY_DEFINITION = {
  id: '00000000-0000-4000-8000-00000000d197',
  entityType: 'customer',
  key: 'loyalty_tier',
  label: { en: 'Loyalty tier' },
  labelDefault: 'Loyalty tier',
  valueType: 'text',
  required: false,
  sortOrder: 0,
  config: {},
  options: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const writes: string[] = [];
const notesTab = (): HTMLElement => screen.getByRole('tab', { name: /^Notes/ });
const saveButton = (): HTMLElement => screen.getByRole('button', { name: /^Save/ });
const UNSAVED = coreEn['recordTabs.unsaved']!;

async function stageTier(value = 'silver'): Promise<void> {
  await strip();
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.profile')}`) }));
  fireEvent.change(await screen.findByLabelText('Loyalty tier'), { target: { value } });
}

async function stageNotes(value = 'edited'): Promise<void> {
  await strip();
  fireEvent.click(await screen.findByRole('tab', { name: /^Notes/ }));
  fireEvent.change(await screen.findByLabelText('Probe notes'), { target: { value } });
}

describe('CustomerDetail — a contributed tab joins the one Save (spec 197 WP-12, layer 2a, P2.1)', () => {
  beforeEach(() => {
    writes.length = 0;
    notes.invalid = null;
    getSpy.mockImplementation(async (url: string) => {
      if (url === DETAIL_URL) return { data: customer() };
      if (url === '/api/v1/admin/custom-fields/definitions?entityType=customer') return { data: [LOYALTY_DEFINITION] };
      if (url === `${DETAIL_URL}/addresses`) return { data: { organization: [] } };
      return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
    });
    patchSpy.mockImplementation(async (url: string) => {
      writes.push(`PATCH ${url}`);
      return { data: customer() };
    });
    putSpy.mockImplementation(async (url: string) => {
      writes.push(`PUT ${url}`);
      return { data: {} };
    });
  });

  it('counts the participant in the Save, and marks its tab — not Profile — while it holds a change', async () => {
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes();
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`));
    // The participant lives on its own tab: Profile holds nothing unsaved.
    expect(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.profile')}`) })).toHaveAccessibleName(
      T('detail.tabs.profile'),
    );
    await stageTier();
    expect(saveButton()).toHaveTextContent('Save 2 changes');
    // The panel unmounted with the switch; the session keeps its draft and its tab (FR-033).
    expect(screen.queryByLabelText('Probe notes')).toBeNull();
    expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`);
    fireEvent.click(notesTab());
    expect(await screen.findByLabelText('Probe notes')).toHaveValue('edited');
  });

  it('writes the host’s change first and the participant’s second, then clears the marker', async () => {
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes();
    await stageTier();
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toEqual([`PATCH ${CUSTOM_FIELDS_URL}`, `PUT ${NOTES_URL}`]));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
  });

  it('Show on a refused participant selects the contributed tab and focuses its first invalid field', async () => {
    notes.invalid = 'Not valid notes';
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes('bad');
    await stageTier();
    fireEvent.click(saveButton());

    const heading = await screen.findByText(coreEn['saveSession.summary.refused']!);
    const summary = heading.closest('[role="alert"]') ?? heading.parentElement!.parentElement!;
    expect(writes).toEqual([]);
    expect(summary).toHaveTextContent('Probe notes — 1 problem');
    fireEvent.click(within(summary as HTMLElement).getByRole('button', { name: /Probe notes/ }));
    await waitFor(() => expect(notesTab()).toHaveAttribute('aria-selected', 'true'));
    expect(search().get('tab')).toBe('test_probe.notes');
    expect(await screen.findByText('Not valid notes')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Probe notes')));
  });

  it('keeps a failed participant staged after the host saved, and the next Save writes only it', async () => {
    putSpy.mockImplementationOnce(async (url: string) => {
      writes.push(`PUT ${url}`);
      throw new ApiError(500, { error: { code: 'INTERNAL', message: 'The server failed.', requestId: 'r' } } as never);
    });
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes();
    await stageTier();
    fireEvent.click(saveButton());

    expect(await screen.findByText(coreEn['saveSession.summary.partial']!)).toBeInTheDocument();
    expect(screen.getByText(/Not saved: Probe notes/)).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`);

    writes.length = 0;
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toEqual([`PUT ${NOTES_URL}`]));
    expect(patchSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
  });
});

// --- Layer 2b: slot fields of the customer on a contributed tab -----------------------------

/**
 * `specs/197-universal-record-tabs/` WP-14 (P4, FR-050 – FR-052; User Story 8): the contributor
 * anchors a slot field of `customer_account.edit` to its own tab. The value rides in the host
 * part's one custom-fields `PATCH` as `extensions.test_probe`, and a refusal of it selects the tab.
 */
function CreditPanel(): ReactNode {
  return (
    <div>
      <p>credit panel</p>
      <ContributedTabFields />
    </div>
  );
}

function CreditInput(props: FieldSlotProps<string>): ReactNode {
  return (
    <input
      {...props.control}
      value={props.value ?? ''}
      readOnly={props.readOnly}
      onChange={(event): void => props.onChange(event.target.value)}
    />
  );
}

const CREDIT_REGISTRY: Registry = [
  {
    moduleId: PROBE,
    contributions: {
      zones: [
        recordTabComponent('customer.detail.tabs', () => Promise.resolve({ default: CreditPanel }), {
          tab: { id: 'test_probe.credit', labelKey: 'recordTab.credit' },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
      ],
      fields: [
        {
          fieldSet: 'customer_account',
          forms: ['customer_account.edit'],
          key: 'creditNumber',
          type: 'string',
          anchor: { tab: 'test_probe.credit', position: 'start' },
          weight: 0,
          labelKey: 'slot.creditNumber',
          component: () => Promise.resolve({ default: CreditInput }),
        },
      ],
    },
  },
];

describe('CustomerDetail — slot fields on a contributed tab (spec 197 WP-14, layer 2b, P4)', () => {
  beforeEach(() => {
    getSpy.mockImplementation(async (url: string) => {
      if (url === `${DETAIL_URL}?extensions=${PROBE}`) {
        return { data: { ...customer(), extensions: { [PROBE]: { creditNumber: 'KU-100' } } } };
      }
      if (url === DETAIL_URL) return { data: customer() };
      if (url === `${DETAIL_URL}/addresses`) return { data: { organization: [] } };
      if (url === `${DETAIL_URL}/carts`) return { data: { current: null, abandoned: [] } };
      return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
    });
  });

  it('renders the field on its tab with the stored value, and writes a change in the host part’s one PATCH', async () => {
    renderDetail({ registry: CREDIT_REGISTRY, query: 'tab=test_probe.credit' });
    await strip();
    const field = await within(screen.getByRole('tabpanel')).findByLabelText('Credit insurance number');
    await waitFor(() => expect(field).toHaveValue('KU-100'));
    fireEvent.change(field, { target: { value: 'KU-200' } });
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(CUSTOM_FIELDS_URL, { extensions: { [PROBE]: { creditNumber: 'KU-200' } } }),
    );
  });

  it('a field rule refusing the value selects the contributed tab and shows the message on the field (FR-052)', async () => {
    patchSpy.mockImplementation(async () => {
      throw new ApiError(422, {
        error: {
          code: 'FIELD_RULE_VIOLATION',
          message: 'A field rule refused the change.',
          details: [
            { path: `extensions.${PROBE}.creditNumber`, code: 'pattern', message: 'A credit insurance number is KU- and three digits.' },
          ],
          requestId: 'r',
        },
      } as never);
    });
    renderDetail({ registry: CREDIT_REGISTRY, query: 'tab=test_probe.credit' });
    await strip();
    fireEvent.change(await within(screen.getByRole('tabpanel')).findByLabelText('Credit insurance number'), {
      target: { value: 'bad' },
    });
    // The operator moves on to Profile and saves from there.
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.profile')}`) }));
    await waitFor(() => expect(search().get('tab')).toBeNull());
    expect(screen.queryByLabelText('Credit insurance number')).toBeNull();
    fireEvent.click(saveButton());

    await waitFor(() => expect(search().get('tab')).toBe('test_probe.credit'));
    expect(selected().textContent?.trim()).toBe('Credit');
    expect(await screen.findByText('A credit insurance number is KU- and three digits.')).toBeInTheDocument();
    const field = screen.getByLabelText('Credit insurance number');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('bad');
    await waitFor(() => expect(document.activeElement).toBe(field));
  });
});
