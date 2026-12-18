import { StrictMode, useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordTabComponent, zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { ApiError, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import type { AdminModulePresenceResponse, AdminZoneProps, CompletenessSummary, ScopeRef } from '@endora-commerce/contracts';
import catalogEn from '../../../../packages/modules/catalog/i18n/en.json';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  BASE,
  CH_RETAIL,
  PRODUCT_ID,
  VALID_SCOPES,
  api,
  defaultRead,
  en,
  scopedField,
  scopedValuesResponse,
  setUpEditorApi,
} from './product-editor-harness';

/**
 * `product.editor.tabs` — the tabs other modules add to the product editor's strip
 * (`specs/197-universal-record-tabs/`, WP-3: RT10 – RT14, FR-007, FR-010 – FR-015, FR-020,
 * FR-027; User Stories 1 and 2).
 *
 * `catalog` enumerates the zone with `useRecordTabZone`, splices the contributed run after `seo`
 * (last), and selects a tab from `?tab=<id>` beside `?scope=`. It names no contributor: the
 * contributor here is a test-only module, `test_probe`, present only in this file.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

vi.mock('../../../../packages/modules/catalog/src/admin/components/ProductScopeOverview', () => ({
  ProductScopeOverview: (): string => 'scope overview stub',
}));

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const PROBE = 'test_probe';

interface ProbeProps {
  readonly productId: string;
  readonly productType: string;
  readonly scope: ScopeRef;
}

function ProbePanel({ productId, productType, scope }: ProbeProps): ReactNode {
  return <p>{`probe panel for ${productId} (${productType}) at ${scope.level}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

function SeoStandIn(): ReactNode {
  return <p>seo stand-in</p>;
}

/** The test-only contributor's tabs, each behind a permission of its own. */
const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Warranty (100) is drawn before Logistics (200).
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.logistics', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.warranty', labelKey: 'recordTab.warranty' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // Narrowed with `match`: drawn on a configurable product only (FR-007, US2 scenario 4).
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.matrix', labelKey: 'recordTab.matrix' },
      weight: 300,
      requiredPermission: 'test_probe:read',
      match: { productType: 'configurable' },
    }),
    // A host tab's id and a retired alias the host still redirects: never drawn.
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'details', labelKey: 'recordTab.reserved' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'attachments', labelKey: 'recordTab.reserved' },
      weight: 410,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Logistics' id: the earlier (lighter) one wins.
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.duplicate' },
      weight: 500,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

/** A stand-in for `seo`'s tab body, so the strip has its last host tab and the slot is visible. */
const SEO_STAND_IN: AdminContributions = {
  zones: [zoneComponent('product.editor.seo', () => Promise.resolve({ default: SeoStandIn }))],
};

type Registry = readonly { moduleId: string; contributions: AdminContributions }[];

const REGISTRY: Registry = [
  { moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS },
  { moduleId: 'seo', contributions: SEO_STAND_IN },
];

const PROBE_BUNDLE = {
  'recordTab.logistics': 'Logistics',
  'recordTab.warranty': 'Warranty',
  'recordTab.matrix': 'Variant matrix',
  'recordTab.reserved': 'Reserved probe',
  'recordTab.duplicate': 'Duplicate probe',
  'recordTab.countLabel': '{label}, shipments: {count}',
  'recordTab.notes': 'Notes',
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="navigation">{type}</output>
      <output data-testid="state">{JSON.stringify(location.state)}</output>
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

function renderEditor(
  options: {
    query?: string;
    permissions?: readonly string[];
    off?: Axis;
    registry?: Registry;
    /** The navigation state the editor was opened with (`location.state`). */
    state?: unknown;
  } = {},
): void {
  render(
    <StrictMode>
      <TranslationProvider
        language="en"
        initialBundle={{ catalog: catalogEn as Record<string, string>, [PROBE]: PROBE_BUNDLE, ...shippedCoreBundle('en') }}
      >
        {withSession(
          <MemoryRouter
            initialEntries={[
              { pathname: `/catalog/products/${PRODUCT_ID}`, search: `?${options.query ?? 'scope=global'}`, state: options.state },
            ]}
          >
            <Routes>
              <Route
                path="/catalog/products/:id"
                element={
                  <>
                    <ProductEditor />
                    <LocationProbe />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>,
          {
            session: adminSession({ permissions: options.permissions ?? ['catalog:read', 'catalog:write', 'test_probe:read'] }),
            presence: presence(options.off),
            contributions: [...(options.registry ?? REGISTRY)],
          },
        )}
      </TranslationProvider>
    </StrictMode>,
  );
}

/** Waits for the product read: its SKU line is in the header once `data` is set. */
async function loaded(): Promise<void> {
  await screen.findByText('SKU-1');
}

const tabs = (): HTMLElement[] => within(screen.getByRole('tablist')).getAllByRole('tab');
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const selected = (): HTMLElement => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');

function configurable(scope: ScopeRef): ReturnType<typeof defaultRead> {
  const read = defaultRead(scope);
  return { ...read, data: { ...read.data, product: { ...read.data.product, type: 'configurable' } } };
}

beforeEach(() => {
  setUpEditorApi();
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('ProductEditor — the product.editor.tabs zone (spec 197 WP-3)', () => {
  it('splices the contributed run after SEO, ordered by weight, with its count and accessible name', async () => {
    renderEditor();
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    const names = tabNames();
    const seo = names.indexOf(en['productEditor.tab.seo']!);
    expect(seo).toBeGreaterThan(-1);
    // The run sits after the host's last tab, lighter first.
    expect(names.slice(seo + 1)).toEqual(['Warranty', 'Logistics 3']);
    expect(counter).toHaveBeenCalledTimes(1);
    expect(counter).toHaveBeenCalledWith(
      {
        productId: PRODUCT_ID,
        productType: 'simple',
        scope: { level: 'global' },
        saveSession: { sessionId: expect.any(String) },
      },
      expect.any(AbortSignal),
    );
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws neither a reserved id (a host tab, a retired alias) nor a duplicate id', async () => {
    renderEditor();
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === en['productEditor.tab.details'])).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderEditor({ query: 'scope=global&tab=test_probe.warranty' });
    await loaded();
    const button = await screen.findByRole('tab', { name: 'Warranty' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The host's own tabs carry none.
    expect(screen.getByRole('tab', { name: en['productEditor.tab.details']! })).not.toHaveAttribute('data-module');
  });

  it('opens a contributed tab on select, replacing the address and keeping ?scope=', async () => {
    renderEditor({ query: 'scope=global&tab=pricing' });
    await loaded();
    fireEvent.click(await screen.findByRole('tab', { name: 'Warranty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.warranty'));
    expect(search().get('scope')).toBe('global');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
  });

  it('keeps the navigation state when a tab is selected, contributed or own (RT12)', async () => {
    const state = { from: 'products-list' };
    renderEditor({ query: 'scope=global&tab=pricing', state });
    await loaded();
    fireEvent.click(await screen.findByRole('tab', { name: 'Warranty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.warranty'));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    fireEvent.click(screen.getByRole('tab', { name: en['productEditor.tab.details']! }));
    await waitFor(() => expect(search().get('tab')).toBe('details'));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it('keeps the navigation state when a missing field opens its tab at the same scope', async () => {
    const completeness: CompletenessSummary = { level: 'channel_language', missing: ['urlKey'] };
    setUpEditorApi({
      read: (scope) =>
        scopedValuesResponse({
          scope,
          validScopes: VALID_SCOPES,
          completeness,
          fields: { urlKey: scopedField<string>(null, { source: 'absent', required: true }) },
        }),
    });
    const state = { from: 'products-list' };
    renderEditor({ query: `scope=cl&channel=${CH_RETAIL}&language=pl-PL&tab=attributes`, state });
    const summary = await screen.findByTestId('completeness-summary');
    fireEvent.click(within(summary).getByRole('link', { name: en['productEditor.field.urlKey']! }));
    await waitFor(() => expect(search().get('tab')).toBe('details'));
    expect(search().get('scope')).toBe('cl');
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it('selects it from ?tab=<id> on first paint, at a channel scope, and hands the panel that scope', async () => {
    renderEditor({ query: `scope=channel&channel=${CH_RETAIL}&tab=test_probe.warranty` });
    await loaded();
    expect(selected().textContent).toBe('Warranty');
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (simple) at channel`),
    ).toBeInTheDocument();
    expect(search().get('scope')).toBe('channel');
    expect(search().get('channel')).toBe(CH_RETAIL);
    expect(search().get('tab')).toBe('test_probe.warranty');
  });

  it('draws a tab matched on productType only on a configurable product', async () => {
    setUpEditorApi({ read: configurable });
    renderEditor({ query: 'scope=global&tab=test_probe.matrix' });
    await loaded();
    await waitFor(() => expect(selected().textContent).toBe('Variant matrix'));
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (configurable) at global`),
    ).toBeInTheDocument();
    expect(tabNames().slice(-3)).toEqual(['Warranty', 'Logistics 3', 'Variant matrix']);
  });

  it('opens Details for ?tab=<id> of a tab whose match disagrees, and leaves the address alone', async () => {
    renderEditor({ query: 'scope=global&tab=test_probe.matrix' });
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).not.toContain('Variant matrix');
    expect(selected().textContent).toBe(en['productEditor.tab.details']);
    expect(search().get('tab')).toBe('test_probe.matrix');
    expect(search().get('scope')).toBe('global');
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['catalog:read', 'catalog:write'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Details, when its module is %s', async (_case, hidden) => {
    renderEditor({ query: 'scope=global&tab=test_probe.warranty', ...hidden });
    await loaded();
    expect(selected().textContent).toBe(en['productEditor.tab.details']);
    expect(tabNames().some((name) => ['Warranty', 'Logistics'].some((label) => name.startsWith(label)))).toBe(false);
    expect(search().get('tab')).toBe('test_probe.warranty');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderEditor({ registry: [] });
    await loaded();
    expect(tabNames()).toEqual(['details', 'attributes', 'pricing', 'media', 'inventory', 'links'].map((id) => en[`productEditor.tab.${id}`]));
  });

  it('calls the hook once, names no contributor, and offers no contributed tab on the create form (FR-015, FR-016)', () => {
    const pages = resolve(process.cwd(), '../packages/modules/catalog/src/admin/pages');
    const editor = readFileSync(resolve(pages, 'ProductEditor.tsx'), 'utf8');
    expect(editor.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(editor).toContain("useRecordTabZone('product.editor.tabs'");
    expect(editor).not.toMatch(/test_probe/);
    const create = readFileSync(resolve(pages, 'ProductCreateForm.tsx'), 'utf8');
    expect(create).not.toMatch(/useRecordTabZone|product\.editor\.tabs/);
  });
});

// --- Layer 2a: a contributed tab that joins the editor's one Save ----------------------------

/**
 * `specs/197-universal-record-tabs/` WP-12, T080 (P2.1, FR-030 – FR-036; User Story 6): the
 * contributor registers one save-session participant, `test_probe:notes`, inside its tab. Its own
 * write is `PUT /probe-notes`, so the order of the writes is the order of `api.put`'s calls.
 */
interface NotesDraft {
  readonly text: string;
}
const NOTES_LOADED: NotesDraft = { text: 'stored' };
type NotesValidate = (draft: NotesDraft) => Promise<{ fields: Record<string, string> }>;
type NotesSave = (draft: NotesDraft) => Promise<NotesDraft>;
const notes: { mounts: number; validate: NotesValidate; save: NotesSave } = {
  mounts: 0,
  validate: async () => ({ fields: {} }),
  save: async (draft) => draft,
};
const NOTES_HANDLERS: SaveParticipantHandlers<NotesDraft> = {
  changeCount: (draft, baseline) => (draft.text === baseline.text ? 0 : 1),
  validate: (draft) => notes.validate(draft),
  save: (draft) => notes.save(draft),
};
const savesNotes: NotesSave = async (draft) => {
  await api.put('/probe-notes', draft);
  return draft;
};

/** The 2a panel: its value lives in the participant's draft only (FR-033). */
function NotesPanel(props: AdminZoneProps<'product.editor.tabs'>): ReactNode {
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
        recordTabComponent('product.editor.tabs', () => Promise.resolve({ default: NotesPanel }), {
          tab: { id: 'test_probe.notes', labelKey: 'recordTab.notes' },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
      ],
    },
  },
  { moduleId: 'seo', contributions: SEO_STAND_IN },
];

const CORE = shippedCoreBundle('en').core as Record<string, string>;
const UNSAVED = CORE['recordTabs.unsaved']!;

function readWithName(scope: ScopeRef): ReturnType<typeof scopedValuesResponse> {
  return scopedValuesResponse({
    scope,
    version: '9',
    validScopes: VALID_SCOPES,
    fields: { name: scopedField('Drill', { source: 'set', ownValue: 'Drill', required: true }) },
  });
}

function apiError(status: number, code: string): ApiError {
  return new ApiError(status, { error: { code, message: code } } as never);
}

/**
 * Every `api.put` call except the editor's last-scope preference, which is not part of a Save.
 *
 * `load()` schedules that preference 500 ms after the scoped values arrive (`prefTimerRef` in
 * `ProductEditor.tsx`), so on a busy machine it lands before a Save assertion and these tests
 * failed by timing rather than by behaviour (issue #2442). The check below asserts that write on
 * its own, so this filter cannot hide a missing one.
 */
const writes = (): string[] =>
  api.put.mock.calls.map(([path]) => String(path)).filter((path) => !path.endsWith('/editor-preference'));

const preferenceCalls = (): unknown[][] =>
  api.put.mock.calls.filter(([path]) => String(path).endsWith('/editor-preference'));
const saveButton = (): HTMLElement => screen.getByTestId('product-save');
const notesTab = (): HTMLElement => screen.getByRole('tab', { name: /^Notes/ });

function openSessionEditor(tab = 'details'): void {
  renderEditor({ registry: SESSION_REGISTRY, query: `scope=global&tab=${tab}` });
}

async function stageName(value = 'Wiertarka'): Promise<void> {
  fireEvent.click(await screen.findByRole('tab', { name: en['productEditor.tab.details']! }));
  fireEvent.change(await screen.findByLabelText(en['productEditor.field.name']!), { target: { value } });
}

async function stageNotes(value = 'edited'): Promise<void> {
  await loaded();
  fireEvent.click(await screen.findByRole('tab', { name: /^Notes/ }));
  fireEvent.change(await screen.findByLabelText('Probe notes'), { target: { value } });
}

describe('ProductEditor — a contributed tab joins the one Save (spec 197 WP-12, layer 2a, P2.1)', () => {
  beforeEach(() => {
    setUpEditorApi({ read: readWithName });
    api.put.mockImplementation(async (path: string) => {
      if (path.endsWith('/scoped-values')) return { ...readWithName({ level: 'global' }), warnings: [] };
      return { data: null };
    });
    notes.mounts = 0;
    notes.validate = async () => ({ fields: {} });
    notes.save = savesNotes;
  });

  it('counts the participant in the Save, and marks its tab while it holds a change, after a switch too', async () => {
    openSessionEditor();
    await stageNotes();
    await waitFor(() => expect(saveButton()).toHaveAccessibleName(/^Save 1 change/));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`));
    await stageName();
    expect(saveButton()).toHaveAccessibleName(/^Save 2 changes/);
    // The panel unmounted with the switch; the session keeps its draft and its tab (FR-033).
    expect(screen.queryByLabelText('Probe notes')).toBeNull();
    expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`);
    fireEvent.click(notesTab());
    expect(await screen.findByLabelText('Probe notes')).toHaveValue('edited');
  });

  it('remembers the scope it opened in one editor-preference write, which is not a Save', async () => {
    openSessionEditor();
    await stageNotes();
    // Wait for the write instead of assuming it has not happened yet (issue #2442).
    await waitFor(() =>
      expect(preferenceCalls()).toEqual([
        [`${BASE}/editor-preference`, { lastChannelId: null, lastLanguageCode: null }],
      ]),
    );
    expect(writes()).toEqual([]);
  });

  it('writes the host’s change first and the participant’s second, then clears the marker', async () => {
    openSessionEditor();
    await stageNotes();
    await stageName();
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes()).toEqual([`${BASE}/scoped-values`, '/probe-notes']));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
    await waitFor(() => expect(screen.getByTestId('product-save-info')).toHaveTextContent('Saved 2 changes at Global.'));
  });

  it('Show on a refused participant selects the contributed tab and focuses its first invalid field', async () => {
    notes.validate = async () => ({ fields: { text: 'Not valid notes' } });
    openSessionEditor();
    await stageNotes('bad');
    await stageName();
    fireEvent.click(saveButton());

    const summary = await screen.findByTestId('product-save-summary');
    expect(writes()).toEqual([]);
    expect(summary).toHaveTextContent('Probe notes — 1 problem');
    fireEvent.click(within(summary).getByRole('button', { name: /Probe notes/ }));
    await waitFor(() => expect(notesTab()).toHaveAttribute('aria-selected', 'true'));
    expect(search().get('tab')).toBe('test_probe.notes');
    expect(await screen.findByText('Not valid notes')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Probe notes')));
  });

  it('keeps a failed participant staged after the host saved, and the next Save writes only it', async () => {
    notes.save = async () => {
      throw apiError(500, 'INTERNAL');
    };
    openSessionEditor();
    await stageNotes();
    await stageName();
    fireEvent.click(saveButton());

    const summary = await screen.findByTestId('product-save-summary');
    expect(summary).toHaveTextContent(CORE['saveSession.summary.partial']!);
    expect(summary).toHaveTextContent('Not saved: Probe notes');
    await waitFor(() => expect(saveButton()).toHaveAccessibleName(/^Save 1 change/));
    expect(notesTab()).toHaveAccessibleName(`Notes (${UNSAVED})`);

    notes.save = savesNotes;
    api.put.mockClear();
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes()).toEqual(['/probe-notes']));
    await waitFor(() => expect(notesTab()).toHaveAccessibleName('Notes'));
  });

  it('Reload after a version conflict discards the participant’s change and remounts its panel', async () => {
    api.put.mockImplementation(async (path: string) => {
      if (path.endsWith('/scoped-values')) throw apiError(409, 'VERSION_CONFLICT');
      return { data: null };
    });
    openSessionEditor();
    await stageName();
    await stageNotes();
    fireEvent.click(saveButton());
    expect(await screen.findByText(en['productEditor.save.error.conflict']!)).toBeInTheDocument();
    expect(writes()).toEqual([`${BASE}/scoped-values`]);

    const mountsBefore = notes.mounts;
    fireEvent.click(screen.getByRole('button', { name: en['productEditor.save.reloadDiscarding']! }));
    await waitFor(() => expect(notes.mounts).toBeGreaterThan(mountsBefore));
    expect(await screen.findByLabelText('Probe notes')).toHaveValue('stored');
    expect(notesTab()).toHaveAccessibleName('Notes');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });
});

// --- Layer 2b: a contributed tab that declares its scopes -----------------------------------

/**
 * `specs/197-universal-record-tabs/` WP-13, T090 (P3, FR-040; User Story 7): `product.editor.tabs`
 * declares the editor's three scope levels, and a contribution may declare the subset its panel
 * supports. Outside it the tab stays in the strip and its body is the editor's global-only notice
 * alone, with *Edit at Global* for an operator who may write; the panel is not mounted (OQ-4 = A,
 * owner 2026-12-04). A tab that declares no scopes renders at every scope with the scope in its
 * props.
 */
const scopedPanels = {
  globalOnly: vi.fn(() => Promise.resolve({ default: ProbePanel })),
  toChannel: vi.fn(() => Promise.resolve({ default: ProbePanel })),
  everywhere: vi.fn(() => Promise.resolve({ default: ProbePanel })),
};

const SCOPED_REGISTRY: Registry = [
  {
    moduleId: PROBE,
    contributions: {
      zones: [
        recordTabComponent('product.editor.tabs', scopedPanels.globalOnly, {
          tab: { id: 'test_probe.warranty', labelKey: 'recordTab.warranty', scopes: ['global'] },
          weight: 100,
          requiredPermission: 'test_probe:read',
        }),
        recordTabComponent('product.editor.tabs', scopedPanels.toChannel, {
          tab: { id: 'test_probe.logistics', labelKey: 'recordTab.logistics', scopes: ['global', 'channel'] },
          weight: 200,
          requiredPermission: 'test_probe:read',
        }),
        recordTabComponent('product.editor.tabs', scopedPanels.everywhere, {
          tab: { id: 'test_probe.notes', labelKey: 'recordTab.notes' },
          weight: 300,
          requiredPermission: 'test_probe:read',
        }),
      ],
    },
  },
  { moduleId: 'seo', contributions: SEO_STAND_IN },
];

const AT_CHANNEL = `scope=channel&channel=${CH_RETAIL}`;
const AT_CL = `scope=cl&channel=${CH_RETAIL}&language=pl-PL`;
const NOT_AT_SCOPE = en['productEditor.contributedTab.notAtScope'];

describe('ProductEditor — a contributed tab’s scopes (spec 197 WP-13, layer 2b, P3)', () => {
  beforeEach(() => {
    for (const panel of Object.values(scopedPanels)) panel.mockClear();
  });

  it('ships the notice’s words in the catalog bundle', () => {
    expect(NOT_AT_SCOPE).toContain('{scope}');
  });

  it('shows the global-only notice alone for a Global-only tab at a channel, and mounts no panel', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CHANNEL}&tab=test_probe.warranty` });
    await loaded();
    // The tab stays in the strip and stays selected (US7 scenario 1).
    await waitFor(() => expect(selected().textContent).toBe('Warranty'));
    const panel = screen.getByRole('tabpanel');
    const notice = await within(panel).findByTestId('global-only-tab-notice');
    expect(notice).toHaveTextContent(NOT_AT_SCOPE!.replace('{scope}', 'Retail PL — all languages'));
    expect(within(notice).getByRole('button', { name: en['productEditor.globalOnlyTab.editAtGlobal']! })).toBeInTheDocument();
    expect(within(panel).queryByText(/probe panel/)).toBeNull();
    expect(scopedPanels.globalOnly).not.toHaveBeenCalled();
    expect(search().get('tab')).toBe('test_probe.warranty');
  });

  it('shows the notice at a channel and language too', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CL}&tab=test_probe.warranty` });
    await loaded();
    expect(await within(screen.getByRole('tabpanel')).findByTestId('global-only-tab-notice')).toBeInTheDocument();
    expect(scopedPanels.globalOnly).not.toHaveBeenCalled();
  });

  it('Edit at Global moves the editor to Global, where the panel renders', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CHANNEL}&tab=test_probe.warranty` });
    await loaded();
    const notice = await within(screen.getByRole('tabpanel')).findByTestId('global-only-tab-notice');
    fireEvent.click(within(notice).getByRole('button', { name: en['productEditor.globalOnlyTab.editAtGlobal']! }));
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`),
    ).toBeInTheDocument();
    expect(search().get('scope')).toBe('global');
    expect(search().get('tab')).toBe('test_probe.warranty');
  });

  it('offers no Edit at Global to an operator who may not write', async () => {
    renderEditor({
      registry: SCOPED_REGISTRY,
      query: `${AT_CHANNEL}&tab=test_probe.warranty`,
      permissions: ['catalog:read', 'test_probe:read'],
    });
    await loaded();
    const notice = await within(screen.getByRole('tabpanel')).findByTestId('global-only-tab-notice');
    expect(within(notice).queryByRole('button')).toBeNull();
  });

  it('renders a Global-only tab’s panel at Global, with no notice', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: 'scope=global&tab=test_probe.warranty' });
    await loaded();
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`)).toBeInTheDocument();
    expect(within(panel).queryByTestId('global-only-tab-notice')).toBeNull();
  });

  it('renders a tab declaring Global and channel at a channel, and the notice at a channel and language (US7 scenario 2)', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CHANNEL}&tab=test_probe.logistics` });
    await loaded();
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (simple) at channel`),
    ).toBeInTheDocument();
    cleanup();
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CL}&tab=test_probe.logistics` });
    await loaded();
    expect(await within(screen.getByRole('tabpanel')).findByTestId('global-only-tab-notice')).toBeInTheDocument();
    expect(screen.queryByText(/probe panel/)).toBeNull();
  });

  it('renders a tab that declares no scopes at every scope, with the scope in its props (US7 scenario 3)', async () => {
    renderEditor({ registry: SCOPED_REGISTRY, query: `${AT_CL}&tab=test_probe.notes` });
    await loaded();
    const panel = screen.getByRole('tabpanel');
    expect(
      await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at channel_language`),
    ).toBeInTheDocument();
    expect(within(panel).queryByTestId('global-only-tab-notice')).toBeNull();
  });
});
