import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useModulePresenceRefresh } from '@endora-commerce/admin-kit/lib';
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import {
  adminSession,
  everyDeclaredModule,
  everyDeclaredPermission,
  modulePresence,
  withSession,
} from '../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../src/modules.generated.js';

/**
 * `specs/209-quote-led-crm/` R-11 (contracts/admin-surfaces.md §1) — a module's sidebar entry
 * conditioned on a surface flag (`whenSetting`) goes through the one predicate: shown while the
 * flag has the value it asks for, hidden otherwise. While the session carries no flag it reads as
 * its declared default, `false` (maintainer review, 2026-12-12): the out-of-mode entry is shown,
 * the in-mode one hidden — mode off looks exactly as before the flag existed. A
 * re-read of the presence payload — what the Settings screen does after a write — re-renders the
 * sidebar without a reload. With no flag declared, nothing else in the sidebar changes.
 */

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));

vi.mock('../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));

vi.mock('../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));

const { AppShell } = await import('../../../packages/admin-shell/src/components/AppShell');

const MODE = 'fixture_flags.mode';

const FIXTURE: AdminContributions = {
  nav: [
    {
      to: '/fixture-flags/plain',
      labelKey: 'nav.plain',
      icon: 'PanelLeft',
      section: 'sales',
      weight: 9001,
    },
    {
      to: '/fixture-flags/in-mode',
      labelKey: 'nav.inMode',
      icon: 'PanelLeft',
      section: 'sales',
      weight: 9002,
      whenSetting: { code: MODE, equals: true },
    },
    {
      to: '/fixture-flags/out-of-mode',
      labelKey: 'nav.outOfMode',
      icon: 'PanelLeft',
      section: 'sales',
      weight: 9003,
      whenSetting: { code: MODE, equals: false },
    },
  ],
};

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.search.openPalette']),
  ...passthroughBundle('fixture_flags', ['nav.plain', 'nav.inMode', 'nav.outOfMode']),
};

function SettingsWrite(): ReactNode {
  const refresh = useModulePresenceRefresh();
  return (
    <button type="button" onClick={() => void refresh()}>
      simulate settings write
    </button>
  );
}

function renderShell(surfaceFlags?: Record<string, boolean>): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<SettingsWrite />} />
          </Route>
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: everyDeclaredPermission() }),
        presence: modulePresence({
          present: [...everyDeclaredModule(), 'fixture_flags'],
          ...(surfaceFlags === undefined ? {} : { surfaceFlags }),
        }),
        registry: [...MODULE_ADMIN_CONTRIBUTIONS, { moduleId: 'fixture_flags', contributions: FIXTURE }],
      },
    ),
    bundle,
  );
}

const fixtureLinks = (): string[] =>
  [...document.querySelectorAll('a[href^="/fixture-flags/"]')].map((link) => link.getAttribute('href') ?? '');

const otherLinks = (): string[] =>
  [...document.querySelectorAll('a[href]')]
    .map((link) => link.getAttribute('href') ?? '')
    .filter((href) => !href.startsWith('/fixture-flags/'))
    .sort();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AppShell — sidebar entries conditioned on a surface flag', () => {
  it('shows the in-mode entry while the flag is true', () => {
    renderShell({ [MODE]: true });
    expect(fixtureLinks()).toEqual(['/fixture-flags/plain', '/fixture-flags/in-mode']);
  });

  it('shows the out-of-mode entry while the flag is false', () => {
    renderShell({ [MODE]: false });
    expect(fixtureLinks()).toEqual(['/fixture-flags/plain', '/fixture-flags/out-of-mode']);
  });

  it('shows the out-of-mode entry when the payload carries no flags (an older backend), and changes nothing else', () => {
    renderShell();
    const withoutFlags = otherLinks();
    expect(fixtureLinks()).toEqual(['/fixture-flags/plain', '/fixture-flags/out-of-mode']);
    cleanup();
    renderShell({ [MODE]: true });
    expect(otherLinks()).toEqual(withoutFlags);
  });

  it('follows a changed flag after the presence payload is re-read, without a reload', async () => {
    renderShell({ [MODE]: false });
    expect(fixtureLinks()).toEqual(['/fixture-flags/plain', '/fixture-flags/out-of-mode']);
    const reread = modulePresence({
      present: [...everyDeclaredModule(), 'fixture_flags'],
      surfaceFlags: { [MODE]: true },
    });
    const fetchSpy = vi.fn(async (url: string) =>
      String(url).endsWith('/api/v1/admin/module-presence')
        ? new Response(JSON.stringify(reread), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'simulate settings write' }));
    });
    await waitFor(() => expect(fixtureLinks()).toEqual(['/fixture-flags/plain', '/fixture-flags/in-mode']));
    expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/api/v1/admin/module-presence'))).toBe(true);
  });
});
