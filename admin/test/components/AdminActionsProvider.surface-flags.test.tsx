import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ModulePresenceProvider, useModulePresenceRefresh } from '@endora-commerce/admin-kit/lib';
import { modulePresence } from '../helpers/render-with-session';

/**
 * `specs/209-quote-led-crm/` T057 — `admin_actions` drops a palette action whose `whenSetting`
 * does not hold, so the palette's list is re-read when the surface flags change (the Settings
 * screen re-reads presence after a write). Without a change, nothing is fetched again.
 */

const getAdminActions = vi.fn(async (_language: string) => ({ data: [], meta: { language: 'en', total: 0, registryVersion: 1 } }));
vi.mock('../../../packages/admin-shell/src/lib/admin-actions/api.js', () => ({ getAdminActions }));

const { AdminActionsProvider, useAdminActionsContext } = await import('../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider');

const MODE = 'crm.quote_led_mode';

function Reread(): ReactNode {
  const refresh = useModulePresenceRefresh();
  return (
    <button type="button" onClick={() => void refresh()}>
      re-read presence
    </button>
  );
}

function Loading(): ReactNode {
  return <p>{useAdminActionsContext().isLoading ? 'loading' : 'loaded'}</p>;
}

function stubPresence(flags: Record<string, boolean>): void {
  const body = JSON.stringify(modulePresence({ present: ['crm'], surfaceFlags: flags }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getAdminActions.mockClear();
});

describe('AdminActionsProvider — follows the surface flags', () => {
  it('re-reads the actions when a flag changes, and not when it stays', async () => {
    render(
      <ModulePresenceProvider initial={modulePresence({ present: ['crm'], surfaceFlags: { [MODE]: false } })}>
        <AdminActionsProvider language="en">
          <Reread />
        </AdminActionsProvider>
      </ModulePresenceProvider>,
    );
    await waitFor(() => expect(getAdminActions).toHaveBeenCalledTimes(1));

    stubPresence({ [MODE]: false });
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 're-read presence' }));
    });
    expect(getAdminActions).toHaveBeenCalledTimes(1);

    stubPresence({ [MODE]: true });
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 're-read presence' }));
    });
    await waitFor(() => expect(getAdminActions).toHaveBeenCalledTimes(2));
  });
});

/** Issue #3787 — one read per page load, sent once the presence has answered. */
describe('AdminActionsProvider — the first read waits for the module presence', () => {
  function boot(answer: Promise<Response>): (language: 'en' | 'pl') => void {
    vi.stubGlobal('fetch', vi.fn(() => answer));
    const tree = (language: 'en' | 'pl'): ReactNode => (
      <ModulePresenceProvider>
        <AdminActionsProvider language={language}>
          <Reread />
          <Loading />
        </AdminActionsProvider>
      </ModulePresenceProvider>
    );
    const { rerender } = render(tree('en'));
    return (language) => rerender(tree(language));
  }

  it('sends one request, in the language known by then', async () => {
    let answer!: (response: Response) => void;
    const setLanguage = boot(new Promise((resolve) => (answer = resolve)));
    // The session's language replaces the default while the presence is on its way.
    setLanguage('pl');
    await act(async () => {});
    expect(getAdminActions).not.toHaveBeenCalled();
    expect(screen.getByText('loading')).toBeInTheDocument();

    const body = JSON.stringify(modulePresence({ present: ['crm'], surfaceFlags: { [MODE]: true } }));
    await act(async () => answer(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })));
    expect(await screen.findByText('loaded')).toBeInTheDocument();
    expect(getAdminActions.mock.calls).toEqual([['pl']]);
  });

  it('still reads the actions when the presence request fails', async () => {
    boot(Promise.reject(new Error('offline')));
    expect(await screen.findByText('loaded')).toBeInTheDocument();
    expect(getAdminActions).toHaveBeenCalledTimes(1);
  });
});
