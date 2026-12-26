import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderShell } from '../helpers/app-shell-preferences';

/**
 * Issue #3201 — Sign out asks the current screen's unsaved-changes guard first, as a link, the
 * command palette and a notification do (#3152). Signing out does not reload the page, so no
 * `beforeunload` asks on its behalf.
 */

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], isLoading: false, error: null }),
}));
vi.mock('../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
  getPromptCapability: async () => ({ status: 'ready', bulkLimit: 500 }),
  listUnseenPromptRequests: async () => [],
  submitPrompt: vi.fn(),
  clarifyPrompt: vi.fn(),
  confirmPrompt: vi.fn(),
  cancelPrompt: vi.fn(),
  getPromptRequest: vi.fn(),
  markPromptRequestSeen: vi.fn(),
}));
vi.mock('../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));
vi.mock('../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));

const { AppShell, resetPromptCapabilityCacheForTesting } = await import(
  '../../../packages/admin-shell/src/components/AppShell'
);

const LOGOUT = '/api/v1/auth/admin/logout';

function DirtyScreen(): ReactNode {
  const [value, setValue] = useState('Draft');
  const guard = useUnsavedChangesGuard({ dirty: value !== '', onDiscard: () => setValue('') });
  return (
    <div>
      <input aria-label="Draft" value={value} onChange={(e) => setValue(e.target.value)} />
      {guard.dialog}
    </div>
  );
}

function signOut(): HTMLElement {
  return screen.getByRole('button', { name: 'Sign out' });
}

let post: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  resetPromptCapabilityCacheForTesting();
  post = vi.spyOn(apiClient, 'post').mockResolvedValue(undefined as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const loggedOut = (): boolean => post.mock.calls.some((call: unknown[]) => call[0] === LOGOUT);

describe('AppShell — Sign out and unsaved changes (#3201)', () => {
  it('asks before signing out of a screen with unsaved changes; Stay keeps the session and the draft', async () => {
    renderShell(AppShell, { path: '/somewhere', content: <DirtyScreen /> });
    await act(async () => fireEvent.click(signOut()));
    expect(await screen.findByRole('dialog', { name: 'Unsaved changes' })).toBeTruthy();
    expect(loggedOut()).toBe(false);
    await act(async () => fireEvent.click(screen.getByTestId('unsaved-changes-stay')));
    expect(loggedOut()).toBe(false);
    expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('Draft');
  });

  it('Discard signs out', async () => {
    renderShell(AppShell, { path: '/somewhere', content: <DirtyScreen /> });
    await act(async () => fireEvent.click(signOut()));
    await act(async () => fireEvent.click(await screen.findByTestId('unsaved-changes-discard')));
    await waitFor(() => expect(loggedOut()).toBe(true));
  });

  it('signs out at once when nothing is unsaved', async () => {
    renderShell(AppShell, { path: '/somewhere' });
    await act(async () => fireEvent.click(signOut()));
    await waitFor(() => expect(loggedOut()).toBe(true));
    expect(screen.queryByTestId('unsaved-changes-stay')).toBeNull();
  });
});
