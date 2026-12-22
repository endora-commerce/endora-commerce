import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { RenderResult } from '@testing-library/react';
import { setMobileViewport } from '../../setup';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';

/**
 * `specs/213-url-redirects/` T072 (US8; Principle XVII item 5) — the admin surface of
 * `url_redirects` switched off, and on again: no sidebar entry and no screen (a deep link answers
 * not-found) while off; all back when on. The palette actions and the settings group are served by
 * the presence-filtered actions and settings endpoints, which drop an off module's entries — that
 * half is `backend/test/contract/url_redirects/off-state.test.ts`'s.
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

const entry = MODULE_ADMIN_CONTRIBUTIONS.find((candidate) => candidate.moduleId === 'url_redirects');
const routes = entry?.contributions.routes ?? [];
const RULE_ID = '00000000-0000-4000-8000-0000000000a1';
const concrete = (path: string): string => path.replace(':id', RULE_ID);

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.section.channels', 'app.moduleScreenLoading', 'app.notFound']),
  ...passthroughBundle('url_redirects', (entry?.contributions.nav ?? []).map((item) => item.labelKey)),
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
            present ? { present: ['url_redirects', 'admin_users'] } : { present: ['admin_users'], absent: ['url_redirects'] },
          )}
          translations={{}}
        />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['url_redirects:read', 'url_redirects:write'] }) },
    ),
    bundle,
  );
}

const sidebarHrefs = (): (string | null)[] => [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));
const notFoundIsRendered = (): boolean => screen.queryAllByText(/app\.notFound/).length > 0;

describe('url_redirects admin surface, on and off (T072)', () => {
  afterEach(() => cleanup());

  it('is registered: the rules, a new and a stored rule, the channel status, the imports, the bulk deletions, the not-found log and the tester', () => {
    expect(routes.map((route) => route.path).sort()).toEqual(
      [
        '/url-redirects',
        '/url-redirects/new',
        '/url-redirects/:id',
        '/url-redirects/status',
        '/url-redirects/imports',
        '/url-redirects/deletions',
        '/url-redirects/not-found',
        '/url-redirects/tester',
      ].sort(),
    );
    expect(entry?.contributions.nav?.map((item) => ({ to: item.to, requiredPermission: item.requiredPermission }))).toEqual([
      { to: '/url-redirects', requiredPermission: 'url_redirects:read' },
    ]);
  });

  it('contributes its sidebar entry and every screen while on', async () => {
    present = true;
    const shell = renderAt('/');
    expect(sidebarHrefs()).toContain('/url-redirects');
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
    expect(sidebarHrefs()).not.toContain('/url-redirects');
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
    expect(sidebarHrefs()).toContain('/url-redirects');
    shell.unmount();
    const screenOn = renderAt('/url-redirects');
    await waitFor(() => expect(notFoundIsRendered()).toBe(false));
    screenOn.unmount();
  });
});
