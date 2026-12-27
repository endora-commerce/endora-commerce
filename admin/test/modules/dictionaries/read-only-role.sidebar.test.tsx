import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { setMobileViewport } from '../../setup';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';

/**
 * Issue #3238 — a role holding `dictionary.read` alone reaches the registry from
 * the sidebar: both entries are there and both screens open. The palette actions
 * stay on `dictionary.write` (an action carries one code), so the sidebar is how
 * a reader gets there. The shell and the screens' fetches are stubbed the way
 * `batch-ten-surfaces.module-owned-surface.test.tsx` stubs them.
 */

vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));
vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider', () => ({
  AdminActionsProvider: ({ children }: { children: ReactNode }) => children,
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
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const pending = (): Promise<never> => new Promise<never>(() => {});
  return {
    ...actual,
    apiClient: { get: vi.fn(pending), post: vi.fn(pending), put: vi.fn(pending), patch: vi.fn(pending), delete: vi.fn(pending) },
  };
});

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

const { App } = await import('../../../../packages/admin-shell/src/App');

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.section.channels', 'app.moduleScreenLoading', 'app.notFound']),
  ...passthroughBundle('dictionaries', ['nav.dictionary.label', 'nav.dictionaryAudit.label', 'page.title', 'audit.page.title']),
};

function renderAt(path: string, permissions: readonly string[]): void {
  setMobileViewport(false);
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: ['dictionaries'] })} translations={{}} />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    bundle,
  );
}

const sidebarHrefs = (): (string | null)[] => [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));
const notFoundIsRendered = (): boolean => screen.queryAllByText(/app\.notFound/).length > 0;

describe('dictionaries — a dictionary.read role reaches the registry from the sidebar (issue #3238)', () => {
  it('shows both sidebar entries', () => {
    renderAt('/', ['dictionary.read']);
    expect(sidebarHrefs()).toEqual(expect.arrayContaining(['/dictionary', '/admin/dictionaries/audit']));
  });

  it.each(['/dictionary', '/admin/dictionaries/audit', '/dictionaries/audit'])('opens %s', async (path) => {
    renderAt(path, ['dictionary.read']);
    await waitFor(() => expect(screen.queryAllByText(/app\.moduleScreenLoading/)).toHaveLength(0));
    expect(notFoundIsRendered()).toBe(false);
  });

  it('shows neither entry to a role holding neither code', () => {
    renderAt('/', ['sales_channels:read']);
    expect(sidebarHrefs()).not.toContain('/dictionary');
    expect(sidebarHrefs()).not.toContain('/admin/dictionaries/audit');
  });
});
