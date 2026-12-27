import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import coreEn from '../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../packages/modules/_i18n/i18n/pl.json';
import { setMobileViewport } from '../setup';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Issue #3214 — the sidebar showed the signed-in administrator's role by its stored name, which is
 * English for a role the platform seeds. It reads the translation the role screens read; a role
 * the shop made keeps its own name.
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

function renderAs(role: { roleCode: string; roleName: string }, language: 'en' | 'pl'): void {
  renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language, setLanguage: () => {} }}>
        <MemoryRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div>home</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      { session: adminSession({ permissions: ['*'], ...role }), presence: modulePresence({ present: everyDeclaredModule() }) },
    ),
    { core: (language === 'pl' ? corePl : coreEn) as Record<string, string> },
    { language },
  );
}

const shownRole = (): string | null => screen.getByText('Ada Min').closest('.meta')!.querySelector('.role')!.textContent;

describe('AppShell — the signed-in role in the sidebar (issue #3214)', () => {
  beforeEach(() => setMobileViewport(false));

  it('names a seeded role in the interface language', () => {
    renderAs({ roleCode: 'platform_admin', roleName: 'Platform administrator' }, 'pl');
    expect(shownRole()).toBe('Administrator platformy');
  });

  it('names a role of the shop as it is stored', () => {
    renderAs({ roleCode: 'sales_team', roleName: 'Dział sprzedaży' }, 'en');
    expect(shownRole()).toBe('Dział sprzedaży');
  });
});
