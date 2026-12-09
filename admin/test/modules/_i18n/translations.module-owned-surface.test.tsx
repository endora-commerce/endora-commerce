import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RenderResult } from '@testing-library/react';
import { setMobileViewport } from '../../setup';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';
import { manifest } from '@endora-commerce/mod-i18n';

/**
 * Spec 206 WP-4 (#2420), T044 and T047 — `_i18n`'s admin surface: Settings →
 * Translations is one route and one sidebar entry under *Platform*, beside
 * Settings (FR-026), gated on `translations:read` (FR-060), and one ⌘K action
 * naming the same route and the same code (Principle XVI). The server half of
 * the palette — that the action is served to a holder of `translations:read`
 * and to nobody else — is `backend/test/unit/_i18n/translations-palette.unit.test.ts`.
 *
 * `_i18n` is the one module whose bundle answers to another namespace (`core`,
 * `exposedBundleNamespace` in its i18n service), so its sidebar label is
 * looked up there; under its module id it would render as a missing key.
 */

const ROUTE = '/settings/translations';

let permissions = new Set<string>();

vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));
vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider', () => ({
  AdminActionsProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));
vi.mock('../../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));
vi.mock('../../../../packages/admin-shell/src/components/IdleLogout', () => ({
  IdleLogout: () => null,
}));
vi.mock('../../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
  getPromptCapability: vi.fn(async () => ({ status: 'disabled', bulkLimit: 0 })),
  listUnseenPromptRequests: vi.fn(async () => []),
  submitPrompt: vi.fn(),
  clarifyPrompt: vi.fn(),
  confirmPrompt: vi.fn(),
  cancelPrompt: vi.fn(),
  getPromptRequest: vi.fn(),
  markPromptRequestSeen: vi.fn(),
}));

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

const { App } = await import('../../../../packages/admin-shell/src/App');
const { contributions } = await import('@endora-commerce/mod-i18n/admin');

const bundle = passthroughBundle('core', [
  'appShell.brand.text',
  'appShell.section.platform',
  'app.moduleScreenLoading',
  'app.notFound',
  'nav.translations.label',
]);

function renderAt(path: string): RenderResult {
  setMobileViewport(false);
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: ['_i18n'] })} translations={{}} />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    bundle,
  );
}

function sidebarHrefs(): (string | null)[] {
  return [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));
}

function bundleOf(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n', `${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

describe('_i18n owns Settings → Translations (spec 206 WP-4)', () => {
  it('declares the route, gated on translations:read', () => {
    expect(contributions.routes).toEqual([
      expect.objectContaining({ path: ROUTE, requiredPermission: 'translations:read', index: true }),
    ]);
  });

  it('declares one sidebar entry under Platform, after Settings', () => {
    expect(contributions.nav).toEqual([
      expect.objectContaining({ to: ROUTE, section: 'platform', requiredPermission: 'translations:read' }),
    ]);
    const weight = contributions.nav![0]!.weight!;
    expect(weight).toBeGreaterThan(200);
    expect(weight).toBeLessThan(300);
  });

  it('declares one palette action naming the same route and the same code (Principle XVI)', () => {
    const action = (manifest.actions ?? []).find((a) => a.targetRoute === ROUTE);
    expect(action).toMatchObject({
      id: 'open-translations',
      requiredPermission: 'translations:read',
      entryApiRoute: '/api/v1/admin/i18n/translations',
      icon: 'Languages',
    });
    // Its copy is in both shipped languages of the module's own bundle.
    for (const language of ['en', 'pl'] as const) {
      const entries = bundleOf(language);
      expect(entries[action!.labelKey]).toBeTruthy();
      expect(entries[action!.descriptionKey!]).toBeTruthy();
      expect(entries[action!.keywordsKey!]).toBeTruthy();
      expect(entries['nav.translations.label']).toBeTruthy();
    }
  });

  it('shows the sidebar entry to a holder of translations:read, labelled from the core bundle', () => {
    permissions = new Set(['translations:read']);
    renderAt('/');
    expect(sidebarHrefs()).toContain(ROUTE);
    // `App` mounts its own provider over `translations={{}}`, so the label renders as the
    // resolver's placeholder — `<scope>.<key>` — which names the scope it was looked up in:
    // `core`, where `_i18n`'s bundle is served, and not `_i18n`, where nothing is.
    expect(screen.getByRole('link', { name: 'core.nav.translations.label' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '_i18n.nav.translations.label' })).toBeNull();
  });

  it('shows nothing to an operator without translations:read', () => {
    permissions = new Set(['translations:write', 'settings:read']);
    renderAt('/');
    expect(sidebarHrefs()).not.toContain(ROUTE);
  });
});
