import { describe, expect, it, vi } from 'vitest';
import { waitFor, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { RenderResult } from '@testing-library/react';
import { setMobileViewport } from '../../setup';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { MODULE_BUNDLE } from './fixtures';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';

/**
 * The `staff_announcements` admin surface switched off, and on again
 * (`specs/212-staff-announcements/` task T058; Principle XVII, FR-022).
 *
 * The backend half — every route answering 503 and no palette action served
 * while the module is off — is `backend/test/integration/staff_announcements/off-state.test.ts`.
 * This file owns the other half: no sidebar row and no screen while the module
 * is absent, and both back when it is. The management screens also need
 * `staff_announcements:manage`; *My announcements* needs no code.
 *
 * Each absence comes after a presence seen in the same file — an absence proves
 * nothing until the presence has been seen.
 */

let presentModules = new Set<string>();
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

/** Every screen fetches on mount; a pending answer leaves each in its own loading state. */
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  const pending = (): Promise<never> => new Promise<never>(() => {});
  return {
    ...actual,
    apiClient: {
      get: vi.fn(pending),
      post: vi.fn(pending),
      put: vi.fn(pending),
      patch: vi.fn(pending),
      delete: vi.fn(pending),
    },
  };
});

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

const { App } = await import('../../../../packages/admin-shell/src/App');

const entry = MODULE_ADMIN_CONTRIBUTIONS.find((candidate) => candidate.moduleId === 'staff_announcements');
const routes = entry?.contributions.routes ?? [];

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.section.messaging', 'app.moduleScreenLoading', 'app.notFound']),
  // Every key the module ships, each resolving to itself: My announcements renders its empty state
  // here and asks for more than the nav labels (review B9).
  ...passthroughBundle('staff_announcements', Object.keys(MODULE_BUNDLE)),
};

/**
 * The bundle goes to `App`'s own `TranslationProvider`, which shadows the outer one: handed `{}`, it
 * logged `[i18n] missing en: staff_announcements.mine.empty.body` and every other key the screens
 * asked for, although the shipped bundles carry them all (review B9).
 */
function renderAt(path: string): RenderResult {
  setMobileViewport(false);
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: [...presentModules] })} translations={bundle} />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    bundle,
  );
}

const sidebarHrefs = (): (string | null)[] =>
  [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));

const notFoundIsRendered = (): boolean => screen.queryAllByText(/app\.notFound/).length > 0;
// Issue #3555: a screen of a module that is on, withheld by permission, names the permission
// it needs instead of answering "not found".
const noAccessIsRendered = (): boolean => screen.queryAllByText(/app\.noAccess\./).length > 0;

const concreteUrl = (pattern: string): string => pattern.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000021201');

const MANAGE = 'staff_announcements:manage';
const MANAGEMENT_PATHS = ['/staff-announcements', '/staff-announcements/new', '/staff-announcements/:id', '/staff-announcements/:id/report'];

describe('staff_announcements admin surface', () => {
  it('is registered: the management screens, the report and the recipient’s two screens', () => {
    expect(routes.map((route) => route.path).sort()).toEqual(
      [...MANAGEMENT_PATHS, '/my-announcements', '/my-announcements/:id'].sort(),
    );
  });

  it('contributes both sidebar rows and every screen while present', async () => {
    presentModules = new Set(['staff_announcements', 'admin_notifications']);
    permissions = new Set([MANAGE]);
    const shell = renderAt('/');
    expect(sidebarHrefs()).toEqual(expect.arrayContaining(['/staff-announcements', '/my-announcements']));
    shell.unmount();
    for (const route of routes) {
      const rendered = renderAt(concreteUrl(route.path));
      await waitFor(() => expect(notFoundIsRendered() || noAccessIsRendered(), route.path).toBe(false));
      rendered.unmount();
    }
  });

  it('gives a staff member without the manage code My announcements only', async () => {
    presentModules = new Set(['staff_announcements', 'admin_notifications']);
    permissions = new Set();
    const shell = renderAt('/');
    expect(sidebarHrefs()).toContain('/my-announcements');
    expect(sidebarHrefs()).not.toContain('/staff-announcements');
    shell.unmount();
    for (const path of MANAGEMENT_PATHS) {
      const refused = renderAt(concreteUrl(path));
      await waitFor(() => expect(noAccessIsRendered(), path).toBe(true));
      refused.unmount();
    }
    const mine = renderAt('/my-announcements');
    await waitFor(() => expect(notFoundIsRendered() || noAccessIsRendered()).toBe(false));
    mine.unmount();
  });

  it('contributes no sidebar row and no screen while the module is switched off', async () => {
    presentModules = new Set(['admin_notifications']);
    permissions = new Set([MANAGE]);
    const shell = renderAt('/');
    expect(sidebarHrefs()).not.toContain('/staff-announcements');
    expect(sidebarHrefs()).not.toContain('/my-announcements');
    shell.unmount();
    for (const route of routes) {
      const deepLink = renderAt(concreteUrl(route.path));
      await waitFor(() => expect(notFoundIsRendered(), route.path).toBe(true));
      deepLink.unmount();
    }
  });

  it('restores every surface when the module is switched on again', async () => {
    presentModules = new Set(['staff_announcements', 'admin_notifications']);
    permissions = new Set([MANAGE]);
    const shell = renderAt('/');
    expect(sidebarHrefs()).toEqual(expect.arrayContaining(['/staff-announcements', '/my-announcements']));
    shell.unmount();
  });
});
