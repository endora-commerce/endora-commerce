import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { apiClient, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { ContributedTabFields, ImmediateBadge } from '@endora-commerce/admin-kit/components';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import type { AdminModulePresenceResponse, AdminZoneProps, FieldSlotProps } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * `organization.detail.tabs` — the tabs other modules add to the organization detail's strip
 * (`specs/197-universal-record-tabs/`, WP-5: RT10 – RT14, FR-010 – FR-014, FR-012, FR-020, FR-027;
 * User Stories 1 and 2).
 *
 * `organizations` enumerates the zone with `useRecordTabZone`, splices the contributed run after
 * its last tab (History), and selects a tab from `?tab=<id>`, with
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
const { ApiError } = await import('@endora-commerce/admin-kit/lib');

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
    'recordTab.notes': 'Notes',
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
  it('splices the contributed run after History, ordered by weight, with its count and accessible name', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([
      T('detail.tabs.overview'),
      T('detail.tabs.members'),
      T('detail.tabs.commerce'),
      T('detail.tabs.tax'),
      T('detail.tabs.sales'),
      T('detail.tabs.history'),
      'Visits',
      'Logistics 3',
    ]);
    expect(counter).toHaveBeenCalledWith(
      { organizationId: ORG_ID, saveSession: { sessionId: expect.any(String) } },
      expect.any(AbortSignal),
    );
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('puts the run after History when Sales is not offered', async () => {
    renderDetail({ permissions: ['customers:read', 'customers:manage', 'test_probe:read'] });
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([
      T('detail.tabs.overview'),
      T('detail.tabs.members'),
      T('detail.tabs.commerce'),
      T('detail.tabs.tax'),
      T('detail.tabs.history'),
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
      T('detail.tabs.history'),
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

// --- Layer 2a: a contributed tab that joins the page's one Save -------------------------------

/**
 * `specs/197-universal-record-tabs/` WP-12, T080 (P2.1, FR-030 – FR-036; User Story 6): the
 * contributor registers one save-session participant, `test_probe:notes`, inside its tab. Its own
 * write is `PUT /probe-notes`; the host part is the organization's `PATCH`. Every write lands in
 * one ordered log.
 */
interface NotesDraft {
  readonly text: string;
}
const NOTES_LOADED: NotesDraft = { text: 'stored' };
const NOTES_URL = '/probe-notes';
const notes: { mounts: number; invalid: string | null } = { mounts: 0, invalid: null };
const NOTES_HANDLERS: SaveParticipantHandlers<NotesDraft> = {
  changeCount: (draft, baseline) => (draft.text === baseline.text ? 0 : 1),
  validate: async () => ({ fields: notes.invalid === null ? {} : { text: notes.invalid } }),
  save: async (draft) => {
    await apiClient.put(NOTES_URL, draft);
    return draft;
  },
};

/** The 2a panel: its value lives in the participant's draft only (FR-033). */
function NotesPanel(props: AdminZoneProps<'organization.detail.tabs'>): ReactNode {
  useEffect(() => {
    notes.mounts += 1;
  }, []);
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
        recordTabComponent('organization.detail.tabs', () => Promise.resolve({ default: NotesPanel }), {
          tab: { id: 'test_probe.notes', labelKey: 'recordTab.notes' },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
      ],
    },
  },
];

const writes: string[] = [];
const notesTab = (): HTMLElement => screen.getByRole('tab', { name: /^Notes/ });
const saveButton = (): HTMLElement => screen.getByRole('button', { name: SAVE });

async function stageEmails(value = 'ops@example.com'): Promise<void> {
  await strip();
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.commerce')}`) }));
  fireEvent.change(await screen.findByLabelText(T('detail.orderConfirmationEmails')), { target: { value } });
}

async function stageNotes(value = 'edited'): Promise<void> {
  await strip();
  fireEvent.click(await screen.findByRole('tab', { name: /^Notes/ }));
  fireEvent.change(await screen.findByLabelText('Probe notes'), { target: { value } });
}

describe('OrganizationDetail — a contributed tab joins the one Save (spec 197 WP-12, layer 2a, P2.1)', () => {
  beforeEach(() => {
    writes.length = 0;
    notes.mounts = 0;
    notes.invalid = null;
    patchSpy.mockImplementation(async (url: string) => {
      writes.push(`PATCH ${url}`);
      return { data: { ...company(), version: 2 } };
    });
    putSpy.mockImplementation(async (url: string) => {
      writes.push(`PUT ${url}`);
      return { data: {} };
    });
  });

  it('counts the participant in the Save, and marks its tab — not Commerce — while it holds a change', async () => {
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes();
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName(`Notes (${coreEn['recordTabs.unsaved']!})`));
    // The participant lives on its own tab: the host's Commerce tab holds nothing unsaved.
    expect(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.commerce')}`) })).toHaveAccessibleName(
      T('detail.tabs.commerce'),
    );
    await stageEmails();
    expect(saveButton()).toHaveTextContent('Save 2 changes');
    // The panel unmounted with the switch; the session keeps its draft and its tab (FR-033).
    expect(screen.queryByLabelText('Probe notes')).toBeNull();
    expect(notesTab()).toHaveAccessibleName(`Notes (${coreEn['recordTabs.unsaved']!})`);
    fireEvent.click(notesTab());
    expect(await screen.findByLabelText('Probe notes')).toHaveValue('edited');
  });

  it('writes the host’s change first and the participant’s second, then clears the marker', async () => {
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes();
    await stageEmails();
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toEqual([`PATCH ${ORG_URL}`, `PUT ${NOTES_URL}`]));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
    await waitFor(() => expect(saveButton()).toHaveAccessibleName('Save'));
  });

  it('Show on a refused participant selects the contributed tab and focuses its first invalid field', async () => {
    notes.invalid = 'Not valid notes';
    renderDetail({ registry: SESSION_REGISTRY });
    await stageNotes('bad');
    await stageEmails();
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
    await stageEmails();
    fireEvent.click(saveButton());

    expect(await screen.findByText(coreEn['saveSession.summary.partial']!)).toBeInTheDocument();
    expect(screen.getByText(/Not saved: Probe notes/)).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    expect(notesTab()).toHaveAccessibleName(`Notes (${coreEn['recordTabs.unsaved']!})`);

    writes.length = 0;
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toEqual([`PUT ${NOTES_URL}`]));
    expect(patchSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
  });

  it('a version conflict discards the participant’s change and remounts its open panel', async () => {
    patchSpy.mockImplementation(async (url: string) => {
      writes.push(`PATCH ${url}`);
      throw new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'Changed elsewhere.', requestId: 'r' } } as never);
    });
    renderDetail({ registry: SESSION_REGISTRY });
    await stageEmails();
    await stageNotes();
    const mountsBefore = notes.mounts;
    fireEvent.click(saveButton());

    expect(await screen.findByText(T('detail.save.conflict'))).toBeInTheDocument();
    expect(writes).toEqual([`PATCH ${ORG_URL}`]);
    await waitFor(() => expect(notes.mounts).toBeGreaterThan(mountsBefore));
    expect(await screen.findByLabelText('Probe notes')).toHaveValue('stored');
    expect(notesTab()).toHaveAccessibleName('Notes');
    expect(saveButton()).toHaveAccessibleName('Save');
  });
});

// --- Layer 2b: slot fields of the organization on a contributed tab -------------------------

/**
 * `specs/197-universal-record-tabs/` WP-14, T100 (P4, FR-050 – FR-052; User Story 8): the
 * contributor adds a tab and anchors a slot field of `organization.edit` to it. The panel places
 * the field with `ContributedTabFields`; the value rides in the organization's one `PATCH` as
 * `extensions.test_probe`, and a refusal of it selects the tab and says so at the field.
 */
function CreditPanel(): ReactNode {
  return (
    <EditorSection title="Credit insurance">
      <p>credit panel</p>
      <ContributedTabFields />
    </EditorSection>
  );
}

function CreditInput(props: FieldSlotProps<string>): ReactNode {
  return <input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const CREDIT_REGISTRY: Registry = [
  {
    moduleId: PROBE,
    contributions: {
      zones: [
        recordTabComponent('organization.detail.tabs', () => Promise.resolve({ default: CreditPanel }), {
          tab: { id: 'test_probe.credit', labelKey: 'recordTab.credit' },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
      ],
      fields: [
        {
          fieldSet: 'organization',
          forms: ['organization.edit'],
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

const creditBundle = { ...bundle, [PROBE]: { ...bundle[PROBE], 'recordTab.credit': 'Credit', 'slot.creditNumber': 'Credit insurance number' } };

function renderCredit(query?: string): void {
  renderWithSession(
    <MemoryRouter initialEntries={[{ pathname: `/organizations/${ORG_ID}`, search: query ? `?${query}` : '' }]}>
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
      session: adminSession({ permissions: ['*'] }),
      presence: presence(),
      contributions: [...CREDIT_REGISTRY],
      bundle: creditBundle,
    },
  );
}

describe('OrganizationDetail — slot fields on a contributed tab (spec 197 WP-14, layer 2b, P4)', () => {
  beforeEach(() => {
    getSpy.mockImplementation(async (url: string) => {
      if (url === `${ORG_URL}?extensions=${PROBE}`) return { data: { ...company(), extensions: { [PROBE]: { creditNumber: 'KU-100' } } } };
      if (url === ORG_URL) return { data: company() };
      if (url === `${ORG_URL}/restrictions`) {
        return { data: { organizationId: ORG_ID, paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 } };
      }
      if (url.startsWith('/api/v1/admin/warehouses')) return { items: [] };
      const channels = organizationSalesChannelsAnswer(url);
      if (channels) return channels;
      return { data: [], items: [], meta: { total: 0, page: 1, pageSize: 20 } };
    });
    patchSpy.mockImplementation(async () => ({ data: { ...company(), version: 2 } }));
  });

  it('renders the field on its tab with the stored value, and writes a change in the organization’s one PATCH', async () => {
    renderCredit('tab=test_probe.credit');
    await strip();
    const field = await within(screen.getByRole('tabpanel')).findByLabelText('Credit insurance number');
    await waitFor(() => expect(field).toHaveValue('KU-100'));
    expect(getSpy).toHaveBeenCalledWith(`${ORG_URL}?extensions=${PROBE}`);
    fireEvent.change(field, { target: { value: 'KU-200' } });
    await waitFor(() => expect(screen.getByRole('button', { name: SAVE })).toHaveTextContent('Save 1 change'));
    fireEvent.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(ORG_URL, { extensions: { [PROBE]: { creditNumber: 'KU-200' } }, expectedUpdatedAt: '2026-05-01T09:00:00.000Z' }),
    );
  });

  it('a field rule refusing the value selects the contributed tab and shows the message on the field (FR-052)', async () => {
    patchSpy.mockImplementation(async () => {
      throw new ApiError(422, {
        error: {
          code: 'FIELD_RULE_VIOLATION',
          message: 'A field rule refused the change.',
          details: [{ path: `extensions.${PROBE}.creditNumber`, code: 'pattern', message: 'A credit insurance number is KU- and three digits.' }],
          requestId: 'r',
        },
      } as never);
    });
    renderCredit('tab=test_probe.credit');
    await strip();
    fireEvent.change(await within(screen.getByRole('tabpanel')).findByLabelText('Credit insurance number'), { target: { value: 'bad' } });
    // The operator moves on to another tab and saves from there.
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.commerce')}`) }));
    await waitFor(() => expect(search().get('tab')).toBe('commerce'));
    expect(screen.queryByLabelText('Credit insurance number')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() => expect(search().get('tab')).toBe('test_probe.credit'));
    expect(selected().textContent?.trim()).toBe('Credit');
    expect(await screen.findByText('A credit insurance number is KU- and three digits.')).toBeInTheDocument();
    const field = screen.getByLabelText('Credit insurance number');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('bad');
    await waitFor(() => expect(document.activeElement).toBe(field));
  });
});
