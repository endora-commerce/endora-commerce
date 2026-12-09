import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ModulePresenceProvider, useModulePresenceRefresh } from '@endora-commerce/admin-kit/lib';
import { modulePresence } from '../helpers/render-with-session';

/**
 * `specs/203-quote-led-crm/` T057 — `admin_actions` drops a palette action whose `whenSetting`
 * does not hold, so the palette's list is re-read when the surface flags change (the Settings
 * screen re-reads presence after a write). Without a change, nothing is fetched again.
 */

const getAdminActions = vi.fn(async () => ({ data: [], meta: { language: 'en', total: 0, registryVersion: 1 } }));
vi.mock('../../../packages/admin-shell/src/lib/admin-actions/api.js', () => ({ getAdminActions }));

const { AdminActionsProvider } = await import('../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider');

const MODE = 'crm.quote_led_mode';

function Reread(): ReactNode {
  const refresh = useModulePresenceRefresh();
  return (
    <button type="button" onClick={() => void refresh()}>
      re-read presence
    </button>
  );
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
