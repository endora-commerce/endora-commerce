import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { RenderResult } from '@testing-library/react';
import { setMobileViewport } from '../../setup';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';

/**
 * `specs/218-filter-landing-pages/` T037 (Principle XVII item 5) — the admin surface of
 * `filter_landing_pages` switched off, and on again: no sidebar entry and no screen (a deep link
 * answers not-found) while off; all back when on. The palette actions and the settings group are
 * served by the presence-filtered actions and settings endpoints, which drop an off module's
 * entries — that half is `backend/test/contract/filter_landing_pages/admin-off-state.test.ts`'s.
 *
 * Each absence comes after a presence seen in the same file.
 */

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
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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

const entry = MODULE_ADMIN_CONTRIBUTIONS.find((candidate) => candidate.moduleId === 'filter_landing_pages');
const routes = entry?.contributions.routes ?? [];
const PAGE_ID = '00000000-0000-4000-8000-0000000000a1';
const concrete = (path: string): string => path.replace(':id', PAGE_ID);

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.section.catalog', 'app.moduleScreenLoading', 'app.notFound']),
  ...passthroughBundle('filter_landing_pages', (entry?.contributions.nav ?? []).map((item) => item.labelKey)),
};

let present = true;

function renderAt(path: string): RenderResult {
  setMobileViewport(false);
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App
          contributions={MODULE_ADMIN_CONTRIBUTIONS}
          modulePresence={modulePresence(
            present
              ? { present: ['filter_landing_pages', 'admin_users'] }
              : { present: ['admin_users'], absent: ['filter_landing_pages'] },
          )}
          translations={{}}
        />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['filter_landing_pages:read', 'filter_landing_pages:write'] }) },
    ),
    bundle,
  );
}

const sidebarHrefs = (): (string | null)[] => [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));
const notFoundIsRendered = (): boolean => screen.queryAllByText(/app\.notFound/).length > 0;

describe('filter_landing_pages admin surface, on and off (T037)', () => {
  afterEach(() => cleanup());

  it('is registered: the list, a new and a stored page, and one sidebar entry under the catalogue', () => {
    expect(routes.map((route) => ({ path: route.path, requiredPermission: route.requiredPermission }))).toEqual([
      { path: '/filter-landing-pages', requiredPermission: 'filter_landing_pages:read' },
      { path: '/filter-landing-pages/new', requiredPermission: 'filter_landing_pages:write' },
      { path: '/filter-landing-pages/:id', requiredPermission: 'filter_landing_pages:read' },
    ]);
    expect(entry?.contributions.nav?.map((item) => ({ to: item.to, section: item.section, requiredPermission: item.requiredPermission }))).toEqual([
      { to: '/filter-landing-pages', section: 'catalog', requiredPermission: 'filter_landing_pages:read' },
    ]);
  });

  it('contributes its sidebar entry and every screen while on', async () => {
    present = true;
    const shell = renderAt('/');
    expect(sidebarHrefs()).toContain('/filter-landing-pages');
    shell.unmount();
    for (const route of routes) {
      const rendered = renderAt(concrete(route.path));
      await waitFor(() => expect(notFoundIsRendered(), route.path).toBe(false));
      rendered.unmount();
    }
  });

  it('contributes no sidebar entry and no screen while off', async () => {
    present = false;
    const shell = renderAt('/');
    expect(sidebarHrefs()).not.toContain('/filter-landing-pages');
    shell.unmount();
    for (const route of routes) {
      const deepLink = renderAt(concrete(route.path));
      await waitFor(() => expect(notFoundIsRendered(), route.path).toBe(true));
      deepLink.unmount();
    }
  });

  it('restores every surface when switched on again', async () => {
    present = true;
    const shell = renderAt('/');
    expect(sidebarHrefs()).toContain('/filter-landing-pages');
    shell.unmount();
    const screenOn = renderAt('/filter-landing-pages');
    await waitFor(() => expect(notFoundIsRendered()).toBe(false));
    screenOn.unmount();
  });
});
