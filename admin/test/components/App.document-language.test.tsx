import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import { useAppLanguage } from '@endora-commerce/admin-kit/i18n';
import { AuthProvider, useAuth } from '@endora-commerce/admin-kit/lib';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../src/modules.generated.js';

/**
 * Issue #3458 — `<html lang>` says the language of the text on the screen
 * (WCAG 2.2 SC 3.1.1). `admin/index.html` ships `en` and nothing changed it, so
 * a screen reader read a Polish panel with English pronunciation.
 *
 * The bundle requests are parked and answered by hand, so the frames in between
 * — the loading screen, a language chosen but not yet loaded — are the subject.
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
  LanguagePicker: function LanguagePicker(): ReactNode {
    const { setLanguage } = useAppLanguage();
    const { logout } = useAuth();
    return (
      <>
        <button type="button" onClick={() => setLanguage('de')}>
          to German
        </button>
        <button type="button" onClick={() => void logout()}>
          sign out now
        </button>
      </>
    );
  },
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

const BUNDLES_PATH = '/api/v1/admin/i18n/bundles';

interface Pending {
  readonly path: string;
  readonly url: string;
  resolve(response: Response): void;
  reject(error: Error): void;
}

/** Every request the shell makes is parked here until the test answers it. */
let pending: Pending[] = [];
const setupFetch = globalThis.fetch;

beforeEach(() => {
  pending = [];
  globalThis.fetch = ((input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, 'http://localhost').pathname;
    return new Promise<Response>((resolve, reject) => {
      pending.push({ path, url, resolve, reject });
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = setupFetch;
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Answer every parked request to `path`, inside `act` so React commits the result. */
async function answer(path: string, respond: (entry: Pending) => void): Promise<void> {
  await waitFor(() => expect(pending.some((p) => p.path === path)).toBe(true));
  await act(async () => {
    for (const entry of pending.filter((p) => p.path === path)) respond(entry);
    pending = pending.filter((p) => p.path !== path);
    await Promise.resolve();
  });
}

const ME_PATH = '/api/v1/admin/me';
const LOGOUT_PATH = '/api/v1/auth/admin/logout';

const NOT_FOUND: Record<string, string> = {
  en: 'Page not found',
  pl: 'Nie znaleziono strony',
  de: 'Seite nicht gefunden',
};

/** Answer the bundle requests of one language, or refuse them. */
async function answerBundle(language: string, respond: 'land' | 'fail' = 'land'): Promise<void> {
  const mine = (p: Pending): boolean =>
    p.path === BUNDLES_PATH && new URL(p.url, 'http://localhost').searchParams.get('language') === language;
  await waitFor(() => expect(pending.some(mine)).toBe(true));
  await act(async () => {
    for (const entry of pending.filter(mine)) {
      if (respond === 'fail') entry.reject(new TypeError('network down'));
      else {
        const bundles = { core: { 'app.notFound': NOT_FOUND[language] } };
        entry.resolve(json({ data: { language, version: 1, bundles } }));
      }
    }
    pending = pending.filter((p) => !mine(p));
    await Promise.resolve();
  });
}

const app: ReactElement = (
  <MemoryRouter initialEntries={['/does-not-exist']}>
    <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: ['settings'] })} />
  </MemoryRouter>
);

function renderSignedIn(preferredLanguage: 'en' | 'pl'): void {
  render(withSession(app, { session: adminSession({ permissions: ['*'], preferredLanguage }) }));
}

const pageLanguage = (): string => document.documentElement.lang;

describe('the language of the page follows the text on it (issue #3458)', () => {
  beforeEach(() => {
    document.documentElement.lang = 'en';
  });

  it('is English on the first loading screen and on the sign-in page, whose texts are English only', async () => {
    document.documentElement.lang = 'pl';
    render(<AuthProvider>{app}</AuthProvider>);
    expect(screen.getByTestId('admin-boot-skeleton')).toBeTruthy();
    expect(pageLanguage()).toBe('en');

    await answer(ME_PATH, (entry) => entry.resolve(new Response('{}', { status: 401 })));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(pageLanguage()).toBe('en');
  });

  it('is the administrator’s language from the first signed-in frame', async () => {
    renderSignedIn('pl');
    expect(screen.getByRole('status', { name: 'Ładowanie panelu administracyjnego…' })).toBeTruthy();
    expect(pageLanguage()).toBe('pl');

    await answerBundle('pl');
    expect(await screen.findByText(NOT_FOUND['pl']!)).toBeTruthy();
    expect(pageLanguage()).toBe('pl');
  });

  it('changes together with the texts, not when the language is chosen', async () => {
    renderSignedIn('pl');
    await answerBundle('pl');
    fireEvent.click(await screen.findByRole('button', { name: 'to German' }));
    expect(screen.getByText(NOT_FOUND['pl']!)).toBeTruthy();
    expect(pageLanguage()).toBe('pl');

    await answerBundle('de');
    expect(await screen.findByText(NOT_FOUND['de']!)).toBeTruthy();
    expect(pageLanguage()).toBe('de');
  });

  it('stays with the old texts when the new ones cannot be loaded', async () => {
    renderSignedIn('pl');
    await answerBundle('pl');
    fireEvent.click(await screen.findByRole('button', { name: 'to German' }));
    await answerBundle('de', 'fail');
    expect(screen.getByText(NOT_FOUND['pl']!)).toBeTruthy();
    expect(pageLanguage()).toBe('pl');
  });

  it('is English again after signing out', async () => {
    renderSignedIn('pl');
    await answerBundle('pl');
    fireEvent.click(await screen.findByRole('button', { name: 'sign out now' }));
    await answer(LOGOUT_PATH, (entry) => entry.resolve(new Response(null, { status: 204 })));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(pageLanguage()).toBe('en');
  });
});
