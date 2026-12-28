import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { RenderResult } from '@testing-library/react';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../src/modules.generated.js';

/**
 * Issue #3214 — `/seo` while `seo` is off answered "Page not found" under the breadcrumb
 * *Channels › SEO*: the trail came from the sidebar entry the absent module still declares. The
 * trail now says what the page says, for a module that is off and for an unknown address alike.
 *
 * The whole `App` is rendered: which routes answer "not found" is `App.tsx`'s to say.
 */

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider', () => ({
  AdminActionsProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));

vi.mock('../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));

vi.mock('../../../packages/admin-shell/src/components/IdleLogout', () => ({
  IdleLogout: () => null,
}));

vi.mock('../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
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
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: vi.fn(async () => ({ data: [] })),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

const { App } = await import('../../../packages/admin-shell/src/App');

const bundle = passthroughBundle('core', ['app.notFound', 'app.moduleScreenLoading']);

function renderAt(path: string, present: readonly string[] = []): RenderResult {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: [...present] })} translations={{}} />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }) },
    ),
    bundle,
  );
}

const trail = (): string[] =>
  [...document.querySelectorAll('.b2b-topbar__crumbs .crumb-link, .b2b-topbar__crumbs .crumb-cur')].map((crumb) => crumb.textContent ?? '');
const NOT_FOUND = ['core.appShell.crumb.notFound'];

describe('the breadcrumb above "Page not found" (issue #3214)', () => {
  it('does not name the screen of a module that is off', async () => {
    renderAt('/seo');
    await screen.findByText(/app\.notFound/);
    expect(trail()).toEqual(NOT_FOUND);
  });

  it('is the same for an address no screen has', async () => {
    renderAt('/no-such/screen');
    await screen.findByText(/app\.notFound/);
    expect(trail()).toEqual(NOT_FOUND);
  });

  it('names the screen while the module is present (positive control)', async () => {
    renderAt('/seo', ['seo']);
    await waitFor(() => expect(trail().at(-1)).toBe('seo.nav.seo.label'));
    expect(screen.queryByText(/app\.notFound/)).toBeNull();
  });
});
