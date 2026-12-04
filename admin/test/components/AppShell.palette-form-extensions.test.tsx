import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { parseBundleKeywords } from '@endora-commerce/contracts';
import type { AdminActionView, GetAdminActionsResponse, SupportedAdminLanguage } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../helpers/render-with-session';
import { AdminActionsProvider } from '../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider';
import { manifest as lifecycleManifest } from '../../../packages/platform/src/lifecycle/manifest';
import { manifest as customFieldsManifest } from '../../../packages/modules/custom_fields/src/manifest';
import enBundle from '../../../packages/platform/src/lifecycle/i18n/en.json';
import plBundle from '../../../packages/platform/src/lifecycle/i18n/pl.json';

/**
 * `specs/193-admin-form-extensions/` T070 (FR-072, US7 scenario 1,
 * Principle XVI) — the `open-form-extensions` action reaches the *Form
 * extensions* screen from ⌘K, in both languages, and is not offered without
 * `platform.modules.read`.
 *
 * The rows are built from the **shipped** declaration — `_lifecycle`'s
 * manifest `actions` and its own bundles, resolved and permission-filtered the
 * way `AdminActionsService` serves them — so the test pins what an operator
 * can actually type.
 */

vi.mock('../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));

vi.mock('../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));

vi.mock('../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
  getPromptCapability: vi.fn(async () => ({ status: 'disabled', bulkLimit: 500 })),
  listUnseenPromptRequests: vi.fn(async () => []),
  submitPrompt: vi.fn(),
  clarifyPrompt: vi.fn(),
  confirmPrompt: vi.fn(),
  cancelPrompt: vi.fn(),
  getPromptRequest: vi.fn(),
  markPromptRequestSeen: vi.fn(),
}));

const BUNDLES: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: enBundle as Record<string, string>,
  pl: plBundle as Record<string, string>,
} as Record<SupportedAdminLanguage, Record<string, string>>;

/** The rows the server serves a holder of `permissions`: an action whose code is not held is not served. */
function servedRows(language: SupportedAdminLanguage, permissions: readonly string[]): AdminActionView[] {
  const bundle = BUNDLES[language];
  const holds = (code: string | undefined): boolean => code === undefined || permissions.includes('*') || permissions.includes(code);
  return (lifecycleManifest.actions ?? [])
    .filter((action) => holds(action.requiredPermission as string | undefined))
    .map((action) => ({
      moduleId: lifecycleManifest.id,
      actionId: action.id,
      label: bundle[action.labelKey] ?? `${lifecycleManifest.id}.${action.labelKey}`,
      description: action.descriptionKey ? (bundle[action.descriptionKey] ?? null) : null,
      icon: action.icon,
      targetRoute: action.targetRoute,
      keywords: [
        ...new Set([
          ...(action.keywords ?? []),
          ...(action.keywordsKey ? parseBundleKeywords(bundle[action.keywordsKey] ?? '') : []),
        ]),
      ],
      weight: action.weight ?? 100,
    }));
}

let currentResponse: GetAdminActionsResponse;

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/api', () => ({
  getAdminActions: vi.fn(async () => currentResponse),
}));

const { AppShell, resetPromptCapabilityCacheForTesting } = await import(
  '../../../packages/admin-shell/src/components/AppShell'
);

const coreBundle = passthroughBundle('core', [
  'appShell.brand.text',
  'appShell.search.placeholder',
  'appShell.search.openPalette',
  'appShell.search.shortcutSymbol',
  'appShell.search.commandPalettePlaceholder',
  'appShell.search.noMatches',
  'appShell.palette.group.navigate',
  'appShell.palette.group.actions',
  'appShell.nav.platformFormExtensions',
]);

async function openPalette(language: SupportedAdminLanguage, permissions: readonly string[]): Promise<HTMLElement> {
  const data = servedRows(language, permissions);
  currentResponse = { data, meta: { language, total: data.length, registryVersion: 1 } };
  renderWithI18n(
    withSession(
      <AdminActionsProvider language={language} initial={currentResponse}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div>Home content</div>} />
              <Route path="/platform/form-extensions" element={<div>Form extensions screen</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AdminActionsProvider>,
      {
        session: adminSession({ permissions, preferredLanguage: language }),
        presence: modulePresence({ present: everyDeclaredModule() }),
      },
    ),
    coreBundle,
  );
  await userEvent.click(within(document.querySelector<HTMLElement>('aside.b2b-sidebar')!).getByRole('button', { name: 'appShell.search.openPalette' }));
  return screen.findByRole('dialog');
}

function rowsFor(dialog: HTMLElement, query: string): HTMLElement[] {
  const input = dialog.querySelector('.b2b-palette__input input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: query } });
  return [...dialog.querySelectorAll<HTMLElement>('.b2b-palette__item')];
}

describe('AppShell palette — the Form extensions screen is reachable (193 T070, Constitution XVI)', () => {
  beforeEach(() => {
    resetPromptCapabilityCacheForTesting();
  });

  it('declares open-form-extensions on /platform/form-extensions behind platform.modules.read, with its keywords', () => {
    const action = lifecycleManifest.actions?.find((candidate) => candidate.id === 'open-form-extensions');
    expect(action).toMatchObject({
      targetRoute: '/platform/form-extensions',
      requiredPermission: 'platform.modules.read',
      keywordsKey: 'actions.openFormExtensions.keywords',
    });
    expect(action?.keywords).toEqual(expect.arrayContaining(['forms', 'fields', 'overrides', 'extensions', 'deployment']));
  });

  it('draws its own glyph, not the one Form layout uses (issue #2113)', () => {
    const extensions = lifecycleManifest.actions?.find((candidate) => candidate.id === 'open-form-extensions');
    const layout = customFieldsManifest.actions?.find((candidate) => candidate.id === 'open-form-layout');
    expect(layout?.icon).toBeTruthy();
    expect(extensions?.icon).toBe('Puzzle');
    expect(extensions?.icon).not.toBe(layout?.icon);
  });

  it.each([
    ['en', ['form extensions', 'forms', 'overrides', 'deployment']],
    ['pl', ['rozszerzenia formularzy', 'formularze', 'nadpisania', 'wdrożenie']],
  ] as const)('finds the screen in a %s-language admin and opens it', async (language, queries) => {
    const label = BUNDLES[language]['actions.openFormExtensions.label'] as string;
    expect(label).toBeTruthy();
    const dialog = await openPalette(language, ['platform.modules.read']);
    for (const query of queries) {
      expect({ query, found: rowsFor(dialog, query).some((el) => (el.textContent ?? '').includes(label)) }).toEqual({
        query,
        found: true,
      });
    }
    const row = rowsFor(dialog, queries[0]).find((el) => (el.textContent ?? '').includes(label));
    await userEvent.click(row!);
    expect(await screen.findByText('Form extensions screen')).toBeTruthy();
  });

  it('is absent without platform.modules.read, as is the sidebar entry', async () => {
    const label = BUNDLES.en['actions.openFormExtensions.label'] as string;
    const dialog = await openPalette('en', ['custom_fields:read']);
    expect(rowsFor(dialog, 'form extensions').some((el) => (el.textContent ?? '').includes(label))).toBe(false);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryAllByText('appShell.nav.platformFormExtensions')).toHaveLength(0);
  });

  it('shows the System entry to a holder of platform.modules.read', async () => {
    await openPalette('en', ['platform.modules.read']);
    await userEvent.keyboard('{Escape}');
    expect(screen.getAllByText('appShell.nav.platformFormExtensions').length).toBeGreaterThan(0);
  });
});
