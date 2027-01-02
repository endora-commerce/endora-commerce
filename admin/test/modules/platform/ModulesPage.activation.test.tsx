import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ModuleListItem, ModulePresence } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { AdminRegistryProvider } from '../../../../packages/admin-shell/src/lib/module-registry/index';

/**
 * D-36a item 1 — the activation control renders on `/platform/modules`.
 *
 * Constitution XVII's three binding requirements are unchanged: exactly one
 * control per module, declared by the owning module's manifest, reachable
 * without CLI access. Only the surface moves, off the Settings screen, so that
 * no module owns the surface that toggles modules — switching Settings off used
 * to take the control that would switch it back on with it.
 */

let listed: ModuleListItem[] = [];
let presence: ModulePresence[] = [];
/** The codes the signed-in admin holds; the activation write needs `platform.modules.activate`. */
let granted: ReadonlySet<string> = new Set(['platform.modules.read', 'platform.modules.activate']);
// Hoisted: `ApiError` is imported statically from the mocked barrel, so the
// factory runs before this file's own top-level statements do.
const { setModuleActivation, refresh } = vi.hoisted(() => ({
  setModuleActivation: vi.fn(async () => ({})),
  refresh: vi.fn(async () => {}),
}));

vi.mock('@endora-commerce/admin-kit/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/admin-kit/lib')>()),
  useModulePresence: () => ({
    modules: presence,
    isPresent: (id: string) => presence.find((m) => m.id === id)?.present ?? false,
    presenceOf: (id: string) => presence.find((m) => m.id === id),
    degraded: false,
    isLoading: false,
    error: null,
    refresh,
  }),
  setModuleActivation,
  getModulePresence: vi.fn(),
  useAuth: () => ({ hasPermission: (code: string) => granted.has('*') || granted.has(code) }),
}));

vi.mock('../../../../packages/admin-shell/src/modules/platform/api', () => ({
  listModules: vi.fn(async () => ({ modules: listed })),
}));

const { ModulesPage } = await import('../../../../packages/admin-shell/src/modules/platform/ModulesPage');

const bundle = passthroughBundle('core', [
  'platform.modules.title',
  'platform.modules.help',
  'platform.modules.empty',
  'platform.modules.column.module',
  'platform.modules.column.platform',
  'platform.modules.column.activation',
  'platform.modules.column.version',
  'platform.modules.column.flags',
  'platform.modules.state.installed',
  'platform.modules.state.notInstalled',
  'platform.modules.activation.on',
  'platform.modules.activation.off',
  'platform.modules.activation.alwaysOn',
  'platform.modules.activation.alwaysOnReason',
  'platform.modules.activation.locked',
  'platform.modules.activation.switchLabel',
  'platform.modules.action.disable',
  'platform.modules.action.confirmDisable',
  'platform.modules.action.confirmDisableKeepsPersonalData',
  'platform.modules.activation.noPermission',
]);

// The two dependency refusals are rendered from the bundle with the blocking
// module ids interpolated, so these two keys carry a template rather than
// resolving to themselves: the assertion below is that the ids reach the
// sentence, which a passthrough key cannot show.
bundle['core']!['platform.modules.error.dependentsPresent'] = 'blocked: {name} needs {modules}';
bundle['core']!['platform.modules.activation.neededBy'] = 'needed by {modules}';
bundle['core']!['platform.modules.activation.neededByLocked'] = 'needed by locked {modules}';
bundle['core']!['platform.modules.activation.needsAbsent'] = 'needs {modules}';
bundle['core']!['platform.modules.error.dependenciesAbsent'] = 'missing: {name} wants {modules}';
bundle['core']!['platform.modules.error.pimConnectorAlreadyActive'] =
  'pim blocked: {name} vs {activeModuleId}';
bundle['core']!['platform.modules.error.erpConnectorAlreadyActive'] =
  'erp blocked: {name} vs {activeModuleId}';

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

async function renderPage(): Promise<void> {
  renderWithI18n(
    <MemoryRouter>
      <AdminRegistryProvider entries={[]}>
        <ModulesPage />
      </AdminRegistryProvider>
    </MemoryRouter>,
    bundle,
  );
  await screen.findByRole('table');
}

function row(moduleId: string): HTMLElement {
  const el = document.querySelector(`[data-module-id="${moduleId}"]`);
  if (!el) throw new Error(`no row rendered for module "${moduleId}"`);
  return el as HTMLElement;
}

beforeEach(() => {
  listed = [];
  presence = [];
  granted = new Set(['platform.modules.read', 'platform.modules.activate']);
  setModuleActivation.mockClear();
  refresh.mockClear();
});

describe('ModulesPage — the activation control lives here now (D-36a)', () => {
  it('switches a module off through the audited endpoint and re-reads presence', async () => {
    listed = [moduleItem({ id: 'blog', name: 'Blog' })];
    presence = [presenceItem({ id: 'blog' })];
    await renderPage();

    await userEvent.click(
      within(row('blog')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );
    await answerConfirm(true);

    await waitFor(() => expect(setModuleActivation).toHaveBeenCalledWith('blog', false));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('offers the way back for a module the operator already switched off', async () => {
    listed = [moduleItem({ id: 'blog', name: 'Blog' })];
    presence = [presenceItem({ id: 'blog', present: false, activated: false })];
    await renderPage();

    await userEvent.click(
      within(row('blog')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );

    expect(setModuleActivation).toHaveBeenCalledWith('blog', true);
  });

  it('confirms before switching off, and abandons the flip when the operator declines', async () => {
    listed = [moduleItem({ id: 'blog', name: 'Blog' })];
    presence = [presenceItem({ id: 'blog' })];
    await renderPage();

    await userEvent.click(
      within(row('blog')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );
    const dialog = await answerConfirm(false);
    expect(dialog).toHaveTextContent('platform.modules.action.confirmDisable');

    expect(setModuleActivation).not.toHaveBeenCalled();
  });

  it('says the erasure waits for a module that declares it keeps personal data while off', async () => {
    // `specs/conventions/module-activation.md`: the module's manifest declares
    // it, and the list carries the declaration. The id is one no module has, so
    // the sentence cannot come from a list of ids in this app.
    listed = [moduleItem({ id: 'keeps_people', name: 'Keeps people', keepsPersonalDataWhileOff: true })];
    presence = [presenceItem({ id: 'keeps_people' })];
    await renderPage();

    await userEvent.click(
      within(row('keeps_people')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );
    const dialog = await screen.findByRole('dialog');
    // Both sentences are the dialog's question, so a screen reader hears the
    // warning with it, as text — no colour, icon or alert carries it.
    const question = document.getElementById(dialog.getAttribute('aria-describedby')!.split(' ')[0]!)!;
    expect(question).toHaveTextContent('platform.modules.action.confirmDisable');
    expect(question).toHaveTextContent('platform.modules.action.confirmDisableKeepsPersonalData');
    expect(within(dialog).queryByRole('alert')).toBeEmptyDOMElement();
    // A statement, not a gate: the operator can still switch the module off.
    await answerConfirm(true);
    await waitFor(() => expect(setModuleActivation).toHaveBeenCalledWith('keeps_people', false));
  });

  it('does not say it for a module that does not declare it', async () => {
    listed = [
      moduleItem({ id: 'blog', name: 'Blog' }),
      moduleItem({ id: 'faq', name: 'FAQ', keepsPersonalDataWhileOff: false }),
    ];
    presence = [presenceItem({ id: 'blog' }), presenceItem({ id: 'faq' })];
    await renderPage();

    for (const id of ['blog', 'faq']) {
      await userEvent.click(
        within(row(id)).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
      );
      const dialog = await answerConfirm(false);
      expect(dialog).toHaveTextContent('platform.modules.action.confirmDisable');
      expect(dialog).not.toHaveTextContent('platform.modules.action.confirmDisableKeepsPersonalData');
    }
  });

  it('does not offer a switch the server would refuse, and says which modules need it', async () => {
    listed = [
      moduleItem({ id: 'promotions', name: 'Promotions' }),
      moduleItem({ id: 'carts', name: 'Carts' }),
      moduleItem({ id: 'quote_requests', name: 'Quote requests' }),
      moduleItem({ id: 'customers', name: 'Customers' }),
      moduleItem({ id: 'autopay', name: 'Autopay' }),
    ];
    presence = [
      presenceItem({ id: 'promotions', activationBlockedBy: ['carts'] }),
      presenceItem({ id: 'carts' }),
      presenceItem({ id: 'quote_requests', activationBlockedBy: ['carts', 'customers'] }),
      presenceItem({ id: 'customers', deactivatable: false, nonDeactivatableReason: 'core' }),
      presenceItem({ id: 'autopay', present: false, activated: false, activationBlockedBy: ['promotions', 'gone'] }),
    ];
    await renderPage();

    const reasons = {
      promotions: 'needed by {modules}'.replace('{modules}', 'Carts'),
      // The one with no switch of its own is the one that decides it.
      quote_requests: 'needed by locked {modules}'.replace('{modules}', 'Customers'),
      autopay: 'needs {modules}'.replace('{modules}', 'Promotions, gone'),
    };
    for (const [id, reason] of Object.entries(reasons)) {
      const control = within(row(id)).getByRole('switch');
      expect(control).toHaveAttribute('aria-disabled', 'true');
      expect(control).toHaveAccessibleDescription(reason);
      // Visible beside the switch too, not only to a screen reader.
      expect(within(row(id)).getAllByText(reason).some((el) => el.getAttribute('aria-hidden') === 'true')).toBe(true);
      await userEvent.click(control);
    }
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(setModuleActivation).not.toHaveBeenCalled();
    // A module nothing blocks keeps its switch.
    expect(within(row('carts')).getByRole('switch')).not.toHaveAttribute('aria-disabled');
  });

  it('offers no control for a module the deployment does not install', async () => {
    listed = [moduleItem({ id: 'ksef', name: 'KSeF', state: 'not-installed' })];
    presence = [presenceItem({ id: 'ksef', present: false, platformState: 'not-installed' })];
    await renderPage();

    // That axis belongs to whoever operates the deployment and is changed with
    // the CLI; a control here would be a promise this screen cannot keep.
    expect(within(row('ksef')).queryByRole('button')).toBeNull();
    expect(within(row('ksef')).queryByRole('switch')).toBeNull();
  });

  it('shows the state on a disabled switch with its reason, and writes nothing, without platform.modules.activate (issue #3238)', async () => {
    granted = new Set(['platform.modules.read']);
    listed = [moduleItem({ id: 'blog', name: 'Blog' }), moduleItem({ id: 'faq', name: 'FAQ' })];
    presence = [presenceItem({ id: 'blog' }), presenceItem({ id: 'faq', activated: false })];
    await renderPage();

    const on = within(row('blog')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ });
    expect(on).toHaveAttribute('aria-checked', 'true');
    expect(on).toHaveAttribute('aria-disabled', 'true');
    expect(on).toHaveAccessibleDescription('platform.modules.activation.noPermission');
    expect(within(row('blog')).getByText('platform.modules.activation.on')).toBeInTheDocument();
    const off = within(row('faq')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ });
    expect(off).toHaveAttribute('aria-checked', 'false');
    expect(off).toHaveAttribute('aria-disabled', 'true');

    await userEvent.click(on);
    await userEvent.click(off);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(setModuleActivation).not.toHaveBeenCalled();
  });

  it('renders a non-deactivatable module locked, with the reason the module itself declared', async () => {
    // T063 / SC-012. The id is deliberately one no module will ever have: the
    // lock and its wording come from the projection, and the admin app contains
    // no list of module ids that may not be switched off.
    listed = [moduleItem({ id: 'load_bearing_thing', name: 'Load-bearing thing' })];
    presence = [
      presenceItem({
        id: 'load_bearing_thing',
        deactivatable: false,
        nonDeactivatableReason: 'Nobody could sign in to switch it back on.',
      }),
    ];
    await renderPage();

    // Issue #1520: a switch that reads on, stays focusable (a natively disabled
    // control drops out of the tab order and its reason is never heard), and
    // carries the module's own reason as its description and tooltip — said
    // once, not as a tooltip *and* a paragraph under it.
    const control = within(row('load_bearing_thing')).getByRole('switch');
    expect(control).toHaveAttribute('aria-checked', 'true');
    expect(control).toHaveAttribute('aria-disabled', 'true');
    expect(control.getAttribute('title')).toBe('Nobody could sign in to switch it back on.');
    expect(control).toHaveAccessibleDescription('Nobody could sign in to switch it back on.');
    expect(
      within(row('load_bearing_thing')).getByText('platform.modules.activation.locked'),
    ).toBeInTheDocument();

    await userEvent.click(control);
    expect(setModuleActivation).not.toHaveBeenCalled();
  });

  it('names the blocking modules when the server refuses the flip (FR-008)', async () => {
    // The refusal an operator is most likely to meet, and the one the sentence
    // has to make actionable: the ids come from `details`, in both languages,
    // rather than from the server's English message.
    setModuleActivation.mockRejectedValueOnce(
      new ApiError(409, {
        error: {
          code: 'MODULE_DEPENDENTS_PRESENT',
          message: 'Module "settings" cannot be switched off while these modules need it: organizations.',
          details: { moduleId: 'settings', blockedBy: ['organizations'] },
          requestId: 'req_test',
        },
      }),
    );
    listed = [
      moduleItem({ id: 'settings', name: 'Settings' }),
      moduleItem({ id: 'organizations', name: 'Organizations' }),
    ];
    presence = [presenceItem({ id: 'settings' }), presenceItem({ id: 'organizations' })];
    await renderPage();

    await userEvent.click(
      within(row('settings')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );
    await answerConfirm(true);

    // Issue #3998 — by the names this screen shows, not by the ids in `details`.
    expect(await screen.findByText('blocked: Settings needs Organizations')).toBeInTheDocument();
  });

  it('names the missing modules by name, and by id only when this screen knows no name (issue #3998)', async () => {
    setModuleActivation.mockRejectedValueOnce(
      new ApiError(409, {
        error: {
          code: 'MODULE_DEPENDENCIES_ABSENT',
          message: 'Module "quotes" cannot be switched on while these modules it needs are absent: pricing, gone.',
          details: { moduleId: 'quotes', missing: ['pricing', 'gone'] },
          requestId: 'req_test',
        },
      }),
    );
    listed = [
      moduleItem({ id: 'quotes', name: 'Quotes' }),
      moduleItem({ id: 'pricing', name: 'Pricing' }),
    ];
    presence = [
      presenceItem({ id: 'quotes', present: false, activated: false }),
      presenceItem({ id: 'pricing' }),
    ];
    await renderPage();

    await userEvent.click(
      within(row('quotes')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );

    expect(await screen.findByText('missing: Quotes wants Pricing, gone')).toBeInTheDocument();
  });

  it('names the incumbent ERP connector when mutual exclusion refuses the flip (FR-006)', async () => {
    setModuleActivation.mockRejectedValueOnce(
      new ApiError(409, {
        error: {
          code: 'ERP_CONNECTOR_ALREADY_ACTIVE',
          message: 'Another ERP connector is already active: erp_incumbent_fixture',
          details: { activeModuleId: 'erp_incumbent_fixture' },
          requestId: 'req_test',
        },
      }),
    );
    listed = [
      moduleItem({ id: 'comarch_xl', name: 'Comarch ERP XL' }),
      moduleItem({ id: 'erp_incumbent_fixture', name: 'Incumbent ERP' }),
    ];
    presence = [
      presenceItem({ id: 'comarch_xl', present: false, activated: false }),
      presenceItem({ id: 'erp_incumbent_fixture' }),
    ];
    await renderPage();

    await userEvent.click(
      within(row('comarch_xl')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );

    // Issue #3998 — the incumbent by the name this screen shows it under.
    expect(await screen.findByText('erp blocked: Comarch ERP XL vs Incumbent ERP')).toBeInTheDocument();
  });

  it('names the incumbent PIM connector when mutual exclusion refuses the flip (FR-003)', async () => {
    setModuleActivation.mockRejectedValueOnce(
      new ApiError(409, {
        error: {
          code: 'PIM_CONNECTOR_ALREADY_ACTIVE',
          message: 'Another PIM connector is already active: pim_ergonode',
          details: { activeModuleId: 'pim_ergonode' },
          requestId: 'req_test',
        },
      }),
    );
    listed = [moduleItem({ id: 'pim_unopim', name: 'UnoPim PIM' })];
    presence = [presenceItem({ id: 'pim_unopim', present: false, activated: false })];
    await renderPage();

    await userEvent.click(
      within(row('pim_unopim')).getByRole('switch', { name: /platform.modules.activation.switchLabel/ }),
    );

    // The incumbent is not listed here, so its id is all there is to name it by.
    expect(
      await screen.findByText('pim blocked: UnoPim PIM vs pim_ergonode'),
    ).toBeInTheDocument();
  });

  it('keeps the server sentence for a refusal that names no modules', async () => {
    // `MODULE_NOT_DEACTIVATABLE` carries the module's own declared reason. A
    // bundle string here would be the hard-coded exception list Constitution
    // XVII forbids, moved into the translations.
    setModuleActivation.mockRejectedValueOnce(
      new ApiError(409, {
        error: {
          code: 'MODULE_NOT_DEACTIVATABLE',
          message: 'The single unit of tenancy.',
          requestId: 'req_test',
        },
      }),
    );
    listed = [moduleItem({ id: 'organizations', name: 'Organizations' })];
    presence = [presenceItem({ id: 'organizations' })];
    await renderPage();

    await userEvent.click(
      within(row('organizations')).getByRole('switch', {
        name: /platform.modules.activation.switchLabel/,
      }),
    );
    await answerConfirm(true);

    expect(await screen.findByText('The single unit of tenancy.')).toBeInTheDocument();
  });

  it('offers no *actionable* control for a module that declares no activation setting', async () => {
    // Feature 074 changed the rendering, not the guarantee. The cell used to be
    // the "No switch yet" label with nothing in it; it is now the locked
    // affordance with its own sentence, so the switch exists and is inert.
    // What must not exist is anything that writes.
    listed = [moduleItem({ id: 'unclassified_module', name: 'Unclassified' })];
    presence = [presenceItem({ id: 'unclassified_module', deactivatable: false })];
    await renderPage();

    const control = within(row('unclassified_module')).getByRole('switch');
    expect(control).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(control);
    expect(setModuleActivation).not.toHaveBeenCalled();
  });
});
