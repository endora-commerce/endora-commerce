import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ModuleListItem, ModulePresence } from '@endora-commerce/contracts';
import userEvent from '@testing-library/user-event';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { expectNoAxeViolations } from '../../helpers/axe';
import {
  AdminRegistryProvider,
  type AdminRegistryEntry,
} from '../../../../packages/admin-shell/src/lib/module-registry/index';

/**
 * Feature 073 / US5 (T059, T062) — "not installed here", "we turned it off"
 * and "cannot be turned off" must read differently.
 *
 * The screen is kernel-served (D-36): no module owns the surface that reports
 * on modules, so nothing here is gated on module presence. It is also the only
 * consumer `GET /api/v1/admin/modules` has ever had, which is why every column
 * it renders is asserted rather than assumed.
 *
 * Both data sources are mocked at the module boundary: the page composes the
 * platform axis (`/admin/modules`, the orchestrator's view) with the effective
 * projection (`/admin/module-presence`), and the states worth distinguishing
 * only exist in the combination.
 */

let listed: ModuleListItem[] = [];
let presence: ModulePresence[] = [];
let degraded = false;
let presenceLoading = false;
let refreshCalls = 0;
let registry: AdminRegistryEntry[] = [];
let visibility: { moduleId: string; visible: boolean }[] | null = null;
/** The codes the signed-in admin holds. */
let granted: ReadonlySet<string> = new Set(['platform.modules.read', 'platform.modules.activate']);

vi.mock('@endora-commerce/admin-kit/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/admin-kit/lib')>()),
  useModulePresence: () => ({
    modules: presence,
    isPresent: (id: string) => presence.find((m) => m.id === id)?.present ?? false,
    presenceOf: (id: string) => presence.find((m) => m.id === id),
    degraded,
    isLoading: presenceLoading,
    error: null,
    refresh: async () => {
      refreshCalls += 1;
    },
  }),
  setModuleActivation: vi.fn(),
  getModulePresence: vi.fn(),
  useAuth: () => ({ hasPermission: (code: string) => granted.has('*') || granted.has(code) }),
}));

vi.mock('../../../../packages/admin-shell/src/modules/platform/api', () => ({
  listModules: vi.fn(async () => ({ modules: listed })),
  listRecentActivityVisibility: vi.fn(async () => {
    if (visibility === null) throw new Error('forbidden');
    return { modules: visibility };
  }),
  setRecentActivityVisibility: vi.fn(async (moduleId: string, visible: boolean) => ({
    module: { moduleId, visible },
  })),
}));

const { ModulesPage } = await import('../../../../packages/admin-shell/src/modules/platform/ModulesPage');

const bundle = passthroughBundle('core', [
  'platform.modules.title',
  'platform.modules.help',
  'platform.modules.degraded',
  'platform.modules.retry',
  'platform.modules.empty',
  'platform.modules.column.module',
  'platform.modules.column.platform',
  'platform.modules.column.activation',
  'platform.modules.column.version',
  'platform.modules.column.flags',
  'platform.modules.column.dashboard',
  'platform.modules.action.disable',
  'platform.modules.toolbar',
  'platform.modules.search',
  'platform.modules.count',
  'platform.modules.countFiltered',
  'platform.modules.group.other',
  'platform.modules.details.toggle',
  'platform.modules.erasure.none',
  'platform.modules.details.dependencies',
  'platform.modules.activation.switchLabel',
  'platform.modules.recentActivity.switchLabel',
  'platform.modules.recentActivity.columnHelp',
  'appShell.section.sales',
  'appShell.section.content',
  'appShell.section.access',
  'appShell.section.platform',
  'common.emptyState.noResults.title',
  'common.emptyState.clearFilters',
  'platform.modules.state.installed',
  'platform.modules.state.disabled',
  'platform.modules.state.installing',
  'platform.modules.state.uninstalled',
  'platform.modules.state.notInstalled',
  'platform.modules.activation.on',
  'platform.modules.activation.off',
  'platform.modules.activation.locked',
  'platform.modules.activation.alwaysOn',
  'platform.modules.activation.alwaysOnReason',
  'platform.modules.flag.orphan',
  'platform.modules.flag.pendingUpgrade',
  'platform.modules.flag.depMissing',
  'platform.modules.flag.depDisabled',
  'platform.modules.versionDrift',
]);
// The chips carry their count, which a passthrough key cannot show.
bundle['core']!['platform.modules.erasure.completed'] = 'Erased {date}';
bundle['core']!['platform.modules.erasure.failed'] = 'Unfinished {date}';
bundle['core']!['platform.modules.filter.on'] = 'On ({count})';
bundle['core']!['platform.modules.filter.off'] = 'Off ({count})';
bundle['core']!['platform.modules.filter.notOffered'] = 'Not offered ({count})';
bundle['core']!['platform.modules.filter.locked'] = 'Locked ({count})';

function moduleItem(patch: Partial<ModuleListItem> & { id: string }): ModuleListItem {
  return {
    name: patch.id,
    description: null,
    version: { registered: '1.0.0', onDisk: '1.0.0' },
    state: 'installed',
    dependencies: [],
    flags: [],
    installedAt: '2026-08-01T00:00:00.000Z',
    lastStateChangeAt: '2026-08-01T00:00:00.000Z',
    ...patch,
  };
}

function presenceItem(patch: Partial<ModulePresence> & { id: string }): ModulePresence {
  return {
    present: true,
    platformState: 'installed',
    activated: true,
    deactivatable: true,
    nonDeactivatableReason: null,
    ...patch,
  };
}

/**
 * Renders the screen and waits for the rows, not for the table.
 *
 * `<Table>` is rendered unconditionally — `loading` decides what goes in the
 * body, never whether the body is there — so `findByRole('table')` is satisfied
 * by the **first** commit, before either fetch has resolved. Every assertion
 * below then reads a row that is not there yet. It passed anyway for as long as
 * both mocked promises settled before that first check ran, and stopped passing
 * under load, where the process is descheduled between the commits and the wait
 * observes the empty one: a race no timeout can repair, because the wait
 * succeeds — on the wrong condition.
 *
 * The condition is derived from the fixture rather than picked: every module
 * `listed` has reached the table. A screen that drops one fails here instead of
 * failing later as a missing row.
 */
async function renderPage(): Promise<void> {
  renderWithI18n(
    <MemoryRouter>
      <AdminRegistryProvider entries={registry}>
        <ModulesPage />
      </AdminRegistryProvider>
    </MemoryRouter>,
    bundle,
  );
  await screen.findByRole('table');
  await waitFor(() =>
    expect(document.querySelectorAll('[data-module-id]')).toHaveLength(listed.length),
  );
}

function row(moduleId: string): HTMLElement {
  const el = document.querySelector(`[data-module-id="${moduleId}"]`);
  if (!el) throw new Error(`no row rendered for module "${moduleId}"`);
  return el as HTMLElement;
}

beforeEach(() => {
  listed = [];
  presence = [];
  degraded = false;
  presenceLoading = false;
  refreshCalls = 0;
  registry = [];
  visibility = null;
  granted = new Set(['platform.modules.read', 'platform.modules.activate']);
});

describe('ModulesPage — the four states read differently (FR-034)', () => {
  it('renders a present module as available and switched on', async () => {
    listed = [moduleItem({ id: 'blog', name: 'Blog' })];
    presence = [presenceItem({ id: 'blog' })];
    await renderPage();

    const blog = row('blog');
    expect(within(blog).getByText('Blog')).toBeInTheDocument();
    expect(within(blog).getByText('platform.modules.state.installed')).toBeInTheDocument();
    expect(within(blog).getByText('platform.modules.activation.on')).toBeInTheDocument();
  });

  it('distinguishes "we turned it off" from "not installed here"', async () => {
    listed = [
      moduleItem({ id: 'blog', name: 'Blog' }),
      moduleItem({ id: 'ksef', name: 'KSeF', state: 'not-installed' }),
    ];
    presence = [
      presenceItem({ id: 'blog', present: false, activated: false }),
      presenceItem({
        id: 'ksef',
        present: false,
        platformState: 'not-installed',
        activated: true,
      }),
    ];
    await renderPage();

    // Deactivated: the deployment offers it, the operator switched it off.
    const blog = row('blog');
    expect(within(blog).getByText('platform.modules.state.installed')).toBeInTheDocument();
    expect(within(blog).getByText('platform.modules.activation.off')).toBeInTheDocument();

    // Platform-unavailable: not the operator's doing and not the operator's to
    // undo, so it never reads as merely "switched off".
    const ksef = row('ksef');
    expect(within(ksef).getByText('platform.modules.state.notInstalled')).toBeInTheDocument();
    expect(
      within(ksef).queryByText('platform.modules.activation.off'),
      'a module the deployment does not offer must not be shown as switched off by the operator',
    ).toBeNull();
  });

  it('renders a non-deactivatable module with its own declared reason', async () => {
    listed = [moduleItem({ id: 'auth', name: 'Authentication' })];
    presence = [
      presenceItem({
        id: 'auth',
        deactivatable: false,
        nonDeactivatableReason: 'Nobody could sign in to switch it back on.',
      }),
    ];
    await renderPage();

    const auth = row('auth');
    expect(within(auth).getByText('platform.modules.activation.locked')).toBeInTheDocument();
    // On, and not switchable: a focusable switch that says why (issue #1520).
    const control = within(auth).getByRole('switch');
    expect(control).toHaveAttribute('aria-checked', 'true');
    expect(control).toHaveAttribute('aria-disabled', 'true');
    expect(control).toHaveAccessibleDescription('Nobody could sign in to switch it back on.');
    // The reason comes from the module's manifest, through the projection —
    // SC-012: no hard-coded list of module ids anywhere in this app.
    expect(
      within(auth).getByText('Nobody could sign in to switch it back on.'),
    ).toBeInTheDocument();
  });

  // Issue #1809 — the list carries the reason in the reader's language; the projection's is English.
  it("says why a module is locked in the list's language, not the projection's English", async () => {
    listed = [
      moduleItem({
        id: 'auth',
        name: 'Uwierzytelnianie',
        nonDeactivatableReason: 'Nikt nie mógłby się zalogować, żeby go z powrotem włączyć.',
      }),
    ];
    presence = [
      presenceItem({
        id: 'auth',
        deactivatable: false,
        nonDeactivatableReason: 'Nobody could sign in to switch it back on.',
      }),
    ];
    await renderPage();

    const auth = row('auth');
    expect(within(auth).getByRole('switch')).toHaveAccessibleDescription(
      'Nikt nie mógłby się zalogować, żeby go z powrotem włączyć.',
    );
    expect(within(auth).queryByText('Nobody could sign in to switch it back on.')).toBeNull();
  });

  it('reads a module that declares no control as always-on, in the locked shape (FR-016)', async () => {
    // Feature 074. This used to render "No switch yet", which announced an
    // omission: 66 of 67 modules were in this state while the conversion sweep
    // ran, and the label named the backlog. The cell says *why there is no
    // switch* instead, in the same affordance a core module's lock uses. An
    // operator learns one rendering for "you cannot switch this"; the
    // difference between "core" and "no seam to close" is carried by the
    // sentence.
    //
    // The subject is a fixture id and not a shipped module, because since D-229
    // no module this repository ships is in this position — `health_checks` was
    // the last and it is the platform's route now. This app renders whatever
    // presence projection it is served, so the branch outlives the module that
    // motivated it: a package from outside this repository can still arrive
    // with no activation block.
    listed = [moduleItem({ id: 'unclassified_module', name: 'Unclassified' })];
    presence = [
      presenceItem({ id: 'unclassified_module', deactivatable: false, nonDeactivatableReason: null }),
    ];
    await renderPage();

    const probes = row('unclassified_module');
    expect(within(probes).getByText('platform.modules.activation.alwaysOn')).toBeInTheDocument();
    expect(
      within(probes).getByText('platform.modules.activation.alwaysOnReason'),
    ).toBeInTheDocument();
    // Not a core lock: that copy states a platform invariant this module does
    // not have.
    expect(within(probes).queryByText('platform.modules.activation.locked')).toBeNull();
    // And the switch reads on like any other present module, because it is: the
    // effective state forces the operator axis true.
    expect(within(probes).getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('selects that copy on the absent declaration, never on the module id (FR-016)', async () => {
    // The property that keeps this from being the hard-coded exception list
    // Constitution XVII prohibits. A future module in the same position gets the
    // same cell without an edit here, and the other row gets an ordinary
    // control the moment its projection carries one.
    listed = [
      moduleItem({ id: 'some_future_module', name: 'Future' }),
      moduleItem({ id: 'unclassified_module', name: 'Unclassified' }),
    ];
    presence = [
      presenceItem({
        id: 'some_future_module',
        deactivatable: false,
        nonDeactivatableReason: null,
      }),
      presenceItem({ id: 'unclassified_module', deactivatable: true, activated: false, present: false }),
    ];
    await renderPage();

    expect(
      within(row('some_future_module')).getByText('platform.modules.activation.alwaysOn'),
    ).toBeInTheDocument();
    expect(
      within(row('unclassified_module')).queryByText('platform.modules.activation.alwaysOn'),
    ).toBeNull();
    expect(
      within(row('unclassified_module')).getByText('platform.modules.activation.off'),
    ).toBeInTheDocument();
  });
});

describe('ModulesPage — platform diagnostics (T062)', () => {
  it('shows version drift between the registered and the on-disk manifest', async () => {
    listed = [
      moduleItem({
        id: 'blog',
        version: { registered: '1.0.0', onDisk: '1.2.0' },
        flags: ['pending-upgrade'],
      }),
    ];
    presence = [presenceItem({ id: 'blog' })];
    await renderPage();

    const blog = row('blog');
    expect(within(blog).getByText('platform.modules.flag.pendingUpgrade')).toBeInTheDocument();
    expect(blog.textContent).toContain('1.0.0');
    expect(blog.textContent).toContain('1.2.0');
  });

  it('flags an orphan row and the two dependency conditions', async () => {
    listed = [
      moduleItem({ id: 'ghost', state: 'installed', flags: ['orphan'], version: { registered: '1.0.0', onDisk: null } }),
      moduleItem({ id: 'quotes', flags: ['dep-missing', 'dep-disabled'], dependencies: ['pricing'] }),
    ];
    presence = [presenceItem({ id: 'quotes' })];
    await renderPage();

    expect(within(row('ghost')).getByText('platform.modules.flag.orphan')).toBeInTheDocument();
    const quotes = row('quotes');
    expect(within(quotes).getByText('platform.modules.flag.depMissing')).toBeInTheDocument();
    expect(within(quotes).getByText('platform.modules.flag.depDisabled')).toBeInTheDocument();
  });

  it('warns when the serving process is refreshing in degraded mode', async () => {
    listed = [moduleItem({ id: 'blog' })];
    presence = [presenceItem({ id: 'blog' })];
    degraded = true;
    await renderPage();

    // Present when the page loads: shown, not announced as an interruption (#1484).
    const banner = screen.getByText('platform.modules.degraded').closest('[data-slot="alert"]');
    expect(banner).not.toBeNull();
    expect(banner).not.toHaveAttribute('role');
    // Issue #2255 — decorative icon stays out of the accessibility tree.
    expect(banner!.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('offers Retry on the degraded note that refreshes presence (issue #2255)', async () => {
    listed = [moduleItem({ id: 'blog' })];
    presence = [presenceItem({ id: 'blog' })];
    degraded = true;
    await renderPage();

    const retry = screen.getByRole('button', { name: 'platform.modules.retry' });
    expect(retry).toBeEnabled();
    await userEvent.click(retry);
    expect(refreshCalls).toBe(1);
  });

  it('disables the degraded Retry while presence is loading (issue #2255)', async () => {
    listed = [moduleItem({ id: 'blog' })];
    presence = [presenceItem({ id: 'blog' })];
    degraded = true;
    presenceLoading = true;
    await renderPage();

    expect(screen.getByRole('button', { name: 'platform.modules.retry' })).toBeDisabled();
  });

  it('renders no degraded warning when the projection is fresh', async () => {
    listed = [moduleItem({ id: 'blog' })];
    presence = [presenceItem({ id: 'blog' })];
    await renderPage();

    expect(screen.queryByText('platform.modules.degraded')).toBeNull();
  });
});

describe('ModulesPage — search, status chips and grouping (issue #1520, SHELL-12)', () => {
  const nav = (section: string) => ({ section, to: '/x', labelKey: 'x', icon: 'Box', weight: 100 });

  function fixture(): void {
    listed = [
      moduleItem({ id: 'orders', name: 'Orders' }),
      moduleItem({ id: 'blog', name: 'Blog', description: 'Posts and authors.' }),
      moduleItem({ id: 'ksef', name: 'KSeF', state: 'not-installed' }),
      moduleItem({ id: 'auth', name: 'Authentication' }),
    ];
    presence = [
      presenceItem({ id: 'orders' }),
      presenceItem({ id: 'blog', present: false, activated: false }),
      presenceItem({ id: 'ksef', present: false, platformState: 'not-installed' }),
      presenceItem({ id: 'auth', deactivatable: false, nonDeactivatableReason: 'Nobody could sign in.' }),
    ];
    registry = [
      { moduleId: 'orders', contributions: { nav: [nav('sales')] } },
      { moduleId: 'blog', contributions: { nav: [nav('content')] } },
    ] as never;
  }

  function shownIds(): string[] {
    return [...document.querySelectorAll('[data-module-id]')].map((el) => el.getAttribute('data-module-id')!);
  }

  it('groups the rows under the sidebar section of their menu entries, with the rest last', async () => {
    fixture();
    await renderPage();

    const groups = [...document.querySelectorAll('[data-module-group]')].map((el) =>
      el.getAttribute('data-module-group'),
    );
    expect(groups).toEqual(['sales', 'content', 'other']);
    const sales = document.querySelector('[data-module-group="sales"]') as HTMLElement;
    expect(within(sales).getByRole('columnheader', { name: /appShell.section.sales/ })).toBeInTheDocument();
    const other = document.querySelector('[data-module-group="other"]') as HTMLElement;
    // Sorted by name inside the group.
    expect(
      [...other.querySelectorAll('[data-module-id]')].map((el) => el.getAttribute('data-module-id')),
    ).toEqual(['auth', 'ksef']);
  });

  it('counts each status on its chip and narrows the list to the pressed ones', async () => {
    fixture();
    await renderPage();

    const toolbar = screen.getByRole('search', { name: 'platform.modules.toolbar' });
    expect(within(toolbar).getByRole('button', { name: 'On (1)' })).toHaveAttribute('aria-pressed', 'false');
    within(toolbar).getByRole('button', { name: 'Off (1)' });
    within(toolbar).getByRole('button', { name: 'Not offered (1)' });
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Locked (1)' }));

    expect(shownIds()).toEqual(['auth']);
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Off (1)' }));
    expect(shownIds().sort()).toEqual(['auth', 'blog']);
  });

  it('searches the name, the id and the description as the operator types', async () => {
    fixture();
    await renderPage();

    await userEvent.type(screen.getByRole('searchbox', { name: 'platform.modules.search' }), 'authors');
    expect(shownIds()).toEqual(['blog']);
  });

  it('says when nothing matches, and Clear filters brings every row back', async () => {
    fixture();
    await renderPage();

    await userEvent.type(screen.getByRole('searchbox', { name: 'platform.modules.search' }), 'zzz');
    expect(document.querySelector('[data-empty-state="no-results"]')).not.toBeNull();
    await userEvent.click(
      within(document.querySelector('[data-empty-state="no-results"]') as HTMLElement).getByRole('button'),
    );
    await waitFor(() => expect(shownIds()).toHaveLength(4));
  });

  it('shows no filled button anywhere: activation is a switch, never a per-row primary', async () => {
    fixture();
    await renderPage();

    // Von Restorff: the screen used to carry one filled "Switch on" per module
    // that was off. Now the off row has a switch, unchecked.
    const blog = within(row('blog')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ });
    expect(blog).toHaveAttribute('aria-checked', 'false');
    expect(within(row('blog')).getByText('platform.modules.activation.off')).toBeInTheDocument();
    const filled = [...document.querySelectorAll('button:not([role="switch"])')].filter((button) =>
      button.className.split(/\s+/).includes('bg-primary'),
    );
    expect(filled).toEqual([]);
  });

  it('keeps the description behind the row disclosure', async () => {
    fixture();
    await renderPage();

    expect(screen.queryByText('Posts and authors.')).toBeNull();
    const toggle = within(row('blog')).getByRole('button', { name: /platform.modules.details.toggle/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(details).toBeVisible();
    expect(within(details).getByText('Posts and authors.')).toBeInTheDocument();

    // A row with nothing to expand has no disclosure.
    expect(within(row('orders')).queryByRole('button')).toBeNull();
  });

  it('renders the dashboard choice as a switch column only when the admin may read it', async () => {
    fixture();
    visibility = [{ moduleId: 'orders', visible: true }];
    await renderPage();

    const dashboard = await within(row('orders')).findByRole('switch', {
      name: /platform.modules.recentActivity.switchLabel/,
    });
    expect(dashboard).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(dashboard);
    await waitFor(() => expect(dashboard).toHaveAttribute('aria-checked', 'false'));
  });

  it('has no axe violations with a row expanded and the dashboard column shown', async () => {
    fixture();
    visibility = [{ moduleId: 'orders', visible: true }];
    await renderPage();
    await within(row('orders')).findByRole('switch', { name: /recentActivity/ });
    await userEvent.click(within(row('auth')).getByRole('button', { name: /details.toggle/ }));
    await expectNoAxeViolations(document.body);
  });

  it('drops the dashboard column when the eligible list cannot be read', async () => {
    fixture();
    visibility = null;
    await renderPage();

    expect(screen.queryByRole('columnheader', { name: /platform.modules.column.dashboard/ })).toBeNull();
  });

  it('does not ask for the dashboard choices without platform.modules.activate (issue #3238)', async () => {
    const api = await import('../../../../packages/admin-shell/src/modules/platform/api');
    vi.mocked(api.listRecentActivityVisibility).mockClear();
    fixture();
    visibility = [{ moduleId: 'orders', visible: true }];
    granted = new Set(['platform.modules.read']);
    await renderPage();

    expect(api.listRecentActivityVisibility).not.toHaveBeenCalled();
    expect(within(row('orders')).queryByRole('switch', { name: /recentActivity/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /platform.modules.column.dashboard/ })).toBeNull();
  });
});

describe('ModulesPage — no modules at all', () => {
  it('renders the no-data empty state rather than an empty table', async () => {
    renderWithI18n(
      <MemoryRouter>
        <AdminRegistryProvider entries={[]}>
          <ModulesPage />
        </AdminRegistryProvider>
      </MemoryRouter>,
      bundle,
    );
    await waitFor(() => expect(document.querySelector('[data-empty-state="no-data"]')).not.toBeNull());
    expect(screen.getByText('platform.modules.empty')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('ModulesPage — how the erasure of personal data stands (#3966)', () => {
  it('shows the last complete run, one that did not finish and that there was none, also of a module that is off, and nothing for the others', async () => {
    listed = [
      moduleItem({ id: 'forms', erasureCompletedAt: '2027-01-01T12:10:00.000Z' }),
      moduleItem({ id: 'crm', erasureCompletedAt: '2026-12-30T12:10:00.000Z', erasureFailedAt: '2027-01-01T12:10:00.000Z' }),
      moduleItem({ id: 'pwa', erasureCompletedAt: null }),
      moduleItem({ id: 'mfa', erasureCompletedAt: null, erasureFailedAt: '2027-01-01T12:10:00.000Z' }),
      moduleItem({ id: 'blog' }),
    ];
    presence = [presenceItem({ id: 'crm', present: false, activated: false }), ...['forms', 'pwa', 'mfa', 'blog'].map((id) => presenceItem({ id }))];
    await renderPage();

    expect(within(row('forms')).getByText(/^Erased .*2027/)).toBeInTheDocument();
    expect(within(row('forms')).queryByText(/Unfinished|erasure/)).toBeNull();
    expect(within(row('crm')).getByText(/^Erased .*2026/)).toBeInTheDocument();
    expect(within(row('crm')).getByText(/^Unfinished .*2027/)).toBeInTheDocument();
    expect(within(row('pwa')).getByText('platform.modules.erasure.none')).toBeInTheDocument();
    expect(within(row('mfa')).getByText(/^Unfinished .*2027/)).toBeInTheDocument();
    expect(within(row('mfa')).queryByText(/Erased|erasure/)).toBeNull();
    expect(within(row('blog')).queryByText(/Erased|Unfinished|erasure/)).toBeNull();
    await expectNoAxeViolations(document.body);
  });
});
