import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useEffect, useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { setMobileViewport } from '../setup';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Issue #2295 (follow-up) — the page's scroll keys reach the page.
 *
 * Since the shell's content area became its own scroller (`.b2b-main-scroller`), the document no
 * longer scrolls at >= 1024 px, and a browser sends PageDown, Space, End and the arrows to the
 * scroller holding the focus — or, with nothing focused, to the document, which no longer moves.
 * Measured in Chromium on a long product: with nothing focused PageDown moved nothing, and after
 * navigating from the sidebar the keys scrolled the sidebar.
 *
 * So `<main>` is programmatically focusable (`tabIndex={-1}`, never in the Tab order, no ring),
 * and the shell hands it the focus in exactly two cases:
 *
 * - **A scroll key pressed with nothing focused** — the browser's own default action then scrolls
 *   the page from the new focus, at its own step sizes (measured: PageDown 563 px, End to the end).
 * - **A route change that left the focus in the shell's chrome or nowhere** — a sidebar or
 *   breadcrumb link, or a page that unmounted with its focused button. Tab then continues into the
 *   new page, and the keys scroll it.
 *
 * It never takes the focus from an element inside the page (a page that autofocuses its first
 * field) nor from anything outside the shell's chrome and page (an open dialog), and it does
 * nothing on the first render.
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

const themeCss = readFileSync(resolve(__dirname, '../../../packages/admin-kit/theme.css'), 'utf8');

function AutofocusPage(): React.ReactNode {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return <input ref={ref} aria-label="First field" />;
}

function DialogOpener(): React.ReactNode {
  const navigate = useNavigate();
  return (
    <div role="dialog" aria-modal="true" aria-label="Dialog">
      <button type="button" onClick={(): void => void navigate('/other')}>
        Go from dialog
      </button>
    </div>
  );
}

function renderShell(url = '/other'): void {
  setMobileViewport(false);
  renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: () => {} }}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<p>Home page</p>} />
              <Route
                path="other"
                element={
                  <>
                    <Link to="/">Back home</Link>
                    <Link to="/autofocus">Autofocus page</Link>
                  </>
                }
              />
              <Route path="autofocus" element={<AutofocusPage />} />
              <Route path="dialog" element={<DialogOpener />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: everyDeclaredModule() }) },
    ),
    passthroughBundle('core', ['appShell.brand.text', 'appShell.brand.dashboardLink']),
  );
}

function main(): HTMLElement {
  const el = document.querySelector<HTMLElement>('main.b2b-main');
  if (el === null) throw new Error('no <main>');
  return el;
}

describe('AppShell — the scroll keys reach the page (#2295)', () => {
  it('makes <main> focusable by script only, with no focus ring', () => {
    renderShell();
    expect(main()).toHaveAttribute('tabindex', '-1');
    const rule = /\.b2b-main:focus\s*\{([^}]*)\}/.exec(themeCss);
    expect(rule?.[1]).toMatch(/outline:\s*none/);
  });

  it('does not move the focus on the first render', () => {
    renderShell();
    expect(document.activeElement).toBe(document.body);
  });

  it.each(['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp', ' '])(
    'gives <main> the focus when %j is pressed with nothing focused',
    (key) => {
      renderShell();
      fireEvent.keyDown(document.body, { key });
      expect(document.activeElement).toBe(main());
    },
  );

  it('leaves the focus alone for other keys, modified keys and keys pressed in a control', () => {
    renderShell();
    fireEvent.keyDown(document.body, { key: 'a' });
    fireEvent.keyDown(document.body, { key: 'PageDown', ctrlKey: true });
    expect(document.activeElement).toBe(document.body);
    const back = document.querySelector<HTMLElement>('a[href="/"]:not(.b2b-sidebar__brand)')!;
    back.focus();
    fireEvent.keyDown(back, { key: 'PageDown' });
    expect(document.activeElement).toBe(back);
  });

  it('moves the focus to <main> after navigating from the sidebar', () => {
    renderShell();
    const brand = document.querySelector<HTMLElement>('.b2b-sidebar__brand')!;
    brand.focus();
    act(() => brand.click());
    expect(document.body).toHaveTextContent('Home page');
    expect(document.activeElement).toBe(main());
  });

  it('moves the focus to <main> when the page that held it is replaced', () => {
    renderShell();
    const back = [...document.querySelectorAll<HTMLAnchorElement>('main a')].find((a) => a.textContent === 'Back home')!;
    back.focus();
    act(() => back.click());
    expect(document.body).toHaveTextContent('Home page');
    expect(document.activeElement).toBe(main());
  });

  it('keeps the focus a new page gives its own field', () => {
    renderShell();
    const brand = document.querySelector<HTMLElement>('.b2b-sidebar__brand')!;
    brand.focus();
    const to = [...document.querySelectorAll<HTMLAnchorElement>('main a')].find((a) => a.textContent === 'Autofocus page')!;
    act(() => to.click());
    expect(document.activeElement).toHaveAccessibleName('First field');
  });

  it('never takes the focus from a dialog', () => {
    renderShell('/dialog');
    // The dialog sits outside the shell's chrome in a real app (a portal); what matters is that
    // the focus is in it, not in the sidebar, the top bar or nowhere.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inDialog = document.createElement('button');
    dialog.appendChild(inDialog);
    document.body.appendChild(dialog);
    inDialog.focus();
    const go = [...document.querySelectorAll<HTMLButtonElement>('main button')].find(
      (b) => b.textContent === 'Go from dialog',
    )!;
    act(() => go.click());
    expect(document.activeElement).toBe(inDialog);
    fireEvent.keyDown(inDialog, { key: 'PageDown' });
    expect(document.activeElement).toBe(inDialog);
    dialog.remove();
  });
});
