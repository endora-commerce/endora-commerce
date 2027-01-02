import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { useBreadcrumbTrail, type PageCrumb } from '@endora-commerce/admin-kit/components';
import { setMobileViewport } from '../setup';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Issue #2629 — a screen appends its own crumbs to the trail the shell derives
 * from the route, so a record's screen can name the record. Before the record
 * loads the crumb reads "…", never the id in the URL; the crumbs go with the
 * screen that set them.
 */

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));

vi.mock('../../../packages/admin-shell/src/components/notifications/useAdminNotifications', () => ({
  useAdminNotifications: () => ({
    items: [],
    unreadCount: 0,
    loading: false,
    error: null,
    refresh: async () => {},
    markRead: async () => {},
    markAllRead: async () => {},
  }),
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

const { AppShell } = await import('../../../packages/admin-shell/src/components/AppShell');

const ORG_ID = '3f2a9c1e-0000-4000-8000-000000000001';

/** A screen that sets `crumbs`, standing in for a record's detail screen. */
function Screen({ crumbs, children }: { crumbs: readonly PageCrumb[]; children?: ReactNode }): ReactNode {
  useBreadcrumbTrail(crumbs);
  return <div>{children ?? 'screen'}</div>;
}

function renderAt(path: string, routes: ReactNode, mobile = false): void {
  setMobileViewport(mobile);
  renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: () => {} }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div>home</div>} />
              {routes}
            </Route>
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: everyDeclaredModule() }) },
    ),
    passthroughBundle('core', []),
  );
}

interface RenderedCrumb {
  text: string;
  href: string | null;
}

function trail(): RenderedCrumb[] {
  return [...document.querySelectorAll('.b2b-topbar__crumbs .crumb-link, .b2b-topbar__crumbs .crumb-cur')].map((el) => ({
    text: el.textContent ?? '',
    href: el.getAttribute('href'),
  }));
}

describe('AppShell — a screen appends its own breadcrumb crumbs (issue #2629)', () => {
  it('without the hook the derived trail is what it was (positive control)', () => {
    renderAt(`/organizations/${ORG_ID}`, <Route path="/organizations/:id" element={<div>plain</div>} />);
    const crumbs = trail();
    expect(crumbs.length).toBeGreaterThan(0);
    expect(crumbs.at(-1)!.href).toBe('/organizations');
  });

  it('appends the record name as the current crumb, after the derived trail linked to the list', () => {
    renderAt(
      `/organizations/${ORG_ID}`,
      <Route path="/organizations/:id" element={<Screen crumbs={[{ label: 'Acme Sp. z o.o.' }]} />} />,
    );
    const crumbs = trail();
    expect(crumbs.at(-1)).toEqual({ text: 'Acme Sp. z o.o.', href: null });
    expect(crumbs.at(-2)!.href).toBe('/organizations');
  });

  it('reads "…" while the record loads, and never the id in the URL', () => {
    renderAt(`/organizations/${ORG_ID}`, <Route path="/organizations/:id" element={<Screen crumbs={[{ label: '' }]} />} />);
    expect(trail().at(-1)).toEqual({ text: '…', href: null });
    expect(document.querySelector('.b2b-topbar__crumbs')!.textContent).not.toContain(ORG_ID);
  });

  it('links a nested screen back to its record', () => {
    renderAt(
      `/organizations/${ORG_ID}/relations`,
      <Route
        path="/organizations/:id/relations"
        element={<Screen crumbs={[{ label: 'Acme Sp. z o.o.', href: `/organizations/${ORG_ID}` }, { label: 'Relations' }]} />}
      />,
    );
    const crumbs = trail();
    expect(crumbs.slice(-2)).toEqual([
      { text: 'Acme Sp. z o.o.', href: `/organizations/${ORG_ID}` },
      { text: 'Relations', href: null },
    ]);
    expect(crumbs.at(-3)!.href).toBe('/organizations');
  });

  it('a screen no route names gets its own trail instead of URL segments', () => {
    renderAt(
      `/tmt-relations/${ORG_ID}`,
      <Route path="/tmt-relations/:id" element={<Screen crumbs={[{ label: 'Acme Sp. z o.o.' }]} />} />,
    );
    expect(trail()).toEqual([{ text: 'Acme Sp. z o.o.', href: null }]);
  });

  it("names the shell's own screens by their sidebar row, and links no crumb to the screen itself (issue #3882)", () => {
    renderAt('/platform/policy-points', <Route path="/platform/policy-points" element={<div>screen</div>} />);
    expect(trail()).toEqual([
      { text: 'core.appShell.section.platform', href: '/platform/modules' },
      { text: 'core.appShell.nav.platformPolicyPoints', href: null },
    ]);
  });

  it('links nothing on the first screen of the section', () => {
    renderAt('/platform/modules', <Route path="/platform/modules" element={<div>screen</div>} />);
    expect(trail().map((crumb) => crumb.href)).toEqual([null, null]);
  });

  it('does not carry the crumbs over to the next screen', async () => {
    renderAt(
      `/organizations/${ORG_ID}`,
      <>
        <Route
          path="/organizations/:id"
          element={
            <Screen crumbs={[{ label: 'Acme Sp. z o.o.' }]}>
              <Link to="/organizations/other">next</Link>
            </Screen>
          }
        />
        <Route path="/organizations/other" element={<div>other</div>} />
      </>,
    );
    expect(trail().at(-1)!.text).toBe('Acme Sp. z o.o.');
    await act(async () => fireEvent.click(screen.getByText('next')));
    expect(screen.getByText('other')).toBeTruthy();
    expect(trail().map((crumb) => crumb.text)).not.toContain('Acme Sp. z o.o.');
  });
});

/**
 * Issue #4008 — on a phone the stylesheet cuts both crumbs with an ellipsis. The cut is CSS only: the
 * link back is still named by the parent's full name, so it says where it leads, and the current crumb
 * still holds the screen's full name.
 */
describe('AppShell — a crumb cut on a phone keeps its full name (issue #4008)', () => {
  const PARENT = 'Zamówienia i rozliczenia magazynowe 2027';
  const CURRENT = 'Stany zamówień wysłanych przed aktualizacją systemu magazynu';

  it('names the link back and the current crumb in full', () => {
    renderAt(
      `/organizations/${ORG_ID}/relations`,
      <Route
        path="/organizations/:id/relations"
        element={<Screen crumbs={[{ label: PARENT, href: `/organizations/${ORG_ID}` }, { label: CURRENT }]} />}
      />,
      true,
    );
    const bar = document.querySelector<HTMLElement>('.b2b-topbar__crumbs')!;
    expect(within(bar).getByRole('link', { name: PARENT })).toHaveAttribute('href', `/organizations/${ORG_ID}`);
    const current = within(bar).getByText(CURRENT);
    expect(current).toHaveClass('crumb-cur');
    expect(current.textContent).toBe(CURRENT);
    // No shorter label stands in for either.
    expect(bar.querySelectorAll('[aria-label], [title]')).toHaveLength(0);
  });
});
