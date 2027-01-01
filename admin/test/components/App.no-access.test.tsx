import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { RenderResult } from '@testing-library/react';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../src/modules.generated.js';

/**
 * Issue #3555 — a screen the operator's role may not open said "Page not found", the same as an
 * address no screen has, so the operator looked for a typo instead of asking for a permission. It
 * now names the permission it needs, by the label the role editor shows. An unknown address, and
 * a screen of a module that is off, still say "not found" (principle XVII).
 *
 * Kept from issue #3214 — `/seo` while `seo` is off answered "Page not found" under the breadcrumb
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

const bundle = {
  core: {
    'app.notFound': 'Page not found.',
    'app.moduleScreenLoading': 'Loading',
    'app.noAccess.one': 'Your role cannot open this screen. It needs the permission: {permission}.',
    'app.noAccess.anyOf': 'Your role cannot open this screen. Any one of these permissions opens it: {permissions}.',
    'app.noAccess.ask': 'Ask an administrator who manages roles to grant it.',
    'appShell.crumb.notFound': 'Not found',
    'adminRoles.permission.admin_users:manage': 'Manage admin users + roles',
    'adminRoles.permission.dictionary.write': 'Manage dictionary registry',
  },
  // The read label lives in the module's own bundle, the write label in the legacy `core` block:
  // the screen finds both, as the role editor does.
  dictionaries: { 'adminRoles.permission.dictionary.read': 'View dictionary registry' },
};

function renderAt(path: string, opts: { permissions: string[]; present?: readonly string[] }): RenderResult {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App
          contributions={MODULE_ADMIN_CONTRIBUTIONS}
          modulePresence={modulePresence({ present: [...(opts.present ?? [])] })}
          translations={bundle}
        />
      </MemoryRouter>,
      { session: adminSession({ permissions: opts.permissions }) },
    ),
    bundle,
  );
}

const alert = (): string => screen.getByRole('alert').textContent ?? '';

describe('a screen the role may not open (issue #3555)', () => {
  it('names the one permission it needs, by its label', async () => {
    renderAt('/admin-users', { permissions: ['catalog:read'], present: ['admin_users'] });
    await waitFor(() => expect(alert()).toContain('Manage admin users + roles'));
    expect(alert()).toContain('Ask an administrator who manages roles to grant it.');
    expect(screen.queryByText('Page not found.')).toBeNull();
    expect(alert()).not.toContain('admin_users:manage');
  });

  it('names each permission that opens it, wherever its label is kept', async () => {
    renderAt('/dictionary', { permissions: ['catalog:read'], present: ['dictionaries'] });
    await waitFor(() => expect(alert()).toContain('Any one of these permissions opens it'));
    expect(alert()).toContain('View dictionary registry');
    expect(alert()).toContain('Manage dictionary registry');
    expect(screen.queryByText('Page not found.')).toBeNull();
  });

  it('falls back to the code for a permission no bundle labels', async () => {
    renderAt('/seo', { permissions: ['orders:read'], present: ['seo'] });
    await waitFor(() => expect(alert()).toContain('catalog:read'));
    expect(alert()).toContain('catalog:write');
  });

  it.each([
    ['/platform/modules', 'platform.modules.read'],
    ['/api-description', 'platform.api_description.read'],
  ])('says the same on a screen of the host itself (%s)', async (path, code) => {
    renderAt(path, { permissions: ['orders:read'] });
    await waitFor(() => expect(alert()).toContain('Your role cannot open this screen'));
    expect(alert()).toContain(code);
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('opens the screen for a role that holds one of them', async () => {
    renderAt('/dictionary', { permissions: ['dictionary.read'], present: ['dictionaries'] });
    await waitFor(() => expect(document.querySelector('.b2b-topbar__crumbs')).not.toBeNull());
    expect(screen.queryByText('Page not found.')).toBeNull();
    expect(screen.queryByRole('alert', { name: /permission/i })).toBeNull();
    expect(screen.queryByText(/Your role cannot open this screen/)).toBeNull();
  });

  it('still says "not found" for an address no screen has', async () => {
    renderAt('/no-such/screen', { permissions: [] });
    await screen.findByText('Page not found.');
    expect(screen.queryByText(/Your role cannot open this screen/)).toBeNull();
  });

  it('says "not found" for a screen of a module that is off, even to a role without its permission', async () => {
    renderAt('/admin-users', { permissions: ['catalog:read'], present: [] });
    await screen.findByText('Page not found.');
    expect(screen.queryByText(/Your role cannot open this screen/)).toBeNull();
    expect(screen.queryByText(/Manage admin users/)).toBeNull();
  });

  it('keeps the breadcrumb from naming the screen it does not show', async () => {
    renderAt('/admin-users', { permissions: ['catalog:read'], present: ['admin_users'] });
    await waitFor(() => expect(alert()).toContain('Manage admin users + roles'));
    const trail = [...document.querySelectorAll('.b2b-topbar__crumbs .crumb-link, .b2b-topbar__crumbs .crumb-cur')].map(
      (crumb) => crumb.textContent ?? '',
    );
    expect(trail).toEqual(['Not found']);
  });
});
