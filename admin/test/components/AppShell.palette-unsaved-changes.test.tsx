import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { renderShell } from '../helpers/app-shell-preferences';

/**
 * Issue #3152 — choosing a screen in the command palette asks the current
 * screen's unsaved-changes guard first, as a link in the sidebar does.
 */

interface ActionRow {
  moduleId: string;
  actionId: string;
  label: string;
  description: string;
  icon: string;
  targetRoute: string;
  keywords: string[];
  weight: number;
}
const action = (actionId: string, label: string, targetRoute: string, moduleId = 'orders'): ActionRow => ({
  moduleId,
  actionId,
  label,
  description: '',
  icon: 'Receipt',
  targetRoute,
  keywords: [],
  weight: 1,
});
let actions: ActionRow[] = [];
let recordHits: Array<{ title: string; targetRoute: string }> = [];

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions, isLoading: false, error: null }),
}));
vi.mock('../../../packages/admin-shell/src/lib/global-search/useGlobalSearch', () => ({
  useGlobalSearch: (_open: boolean, query: string) => ({
    available: recordHits.length > 0,
    state: 'ready',
    searchedQuery: query.trim(),
    minimumQueryLength: 1,
    groups:
      recordHits.length > 0
        ? [
            {
              entityType: 'order',
              label: 'Orders',
              icon: 'Receipt',
              hasMore: false,
              status: 'ok',
              hits: recordHits.map((hit) => ({ ...hit, subtitle: null, status: null })),
            },
          ]
        : [],
  }),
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

async function openPalette(): Promise<HTMLElement> {
  await act(async () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true }));
  return screen.findByRole('dialog');
}

function rowOf(dialog: HTMLElement, text: string): HTMLElement {
  const row = [...dialog.querySelectorAll<HTMLElement>('.b2b-palette__item')].find((el) =>
    el.textContent?.includes(text),
  );
  if (!row) throw new Error(`no palette row reading "${text}"`);
  return row;
}

function location(): string {
  return screen.getByTestId('location').textContent ?? '';
}

beforeEach(() => {
  window.localStorage.clear();
  resetPromptCapabilityCacheForTesting();
  actions = [action('open-orders', 'Open orders', '/orders')];
  recordHits = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AppShell — the command palette and unsaved changes (#3152)', () => {
  it('asks before the palette leaves a screen with unsaved changes; Stay keeps it', async () => {
    renderShell(AppShell, { path: '/somewhere', content: <DirtyScreen /> });
    const dialog = await openPalette();
    await act(async () => fireEvent.click(rowOf(dialog, 'Open orders')));
    expect(await screen.findByRole('dialog', { name: 'Unsaved changes' })).toBeTruthy();
    expect(location()).toBe('/somewhere');
    await act(async () => fireEvent.click(screen.getByTestId('unsaved-changes-stay')));
    expect(location()).toBe('/somewhere');
    expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('Draft');
  });

  it('Stay gives focus back to where it was before the palette opened', async () => {
    renderShell(AppShell, { path: '/somewhere', content: <DirtyScreen /> });
    const draft = screen.getByLabelText('Draft');
    act(() => draft.focus());
    const dialog = await openPalette();
    await act(async () => fireEvent.click(rowOf(dialog, 'Open orders')));
    await screen.findByRole('dialog', { name: 'Unsaved changes' });
    await act(async () => fireEvent.click(screen.getByTestId('unsaved-changes-stay')));
    expect(document.activeElement).toBe(draft);
  });

  it('Discard opens the chosen screen', async () => {
    renderShell(AppShell, { path: '/somewhere', content: <DirtyScreen /> });
    const dialog = await openPalette();
    await act(async () => fireEvent.click(rowOf(dialog, 'Open orders')));
    await act(async () => fireEvent.click(await screen.findByTestId('unsaved-changes-discard')));
    await waitFor(() => expect(location()).toBe('/orders'));
    expect(screen.queryByTestId('unsaved-changes-discard')).toBeNull();
  });

  it('a screen with nothing unsaved is left at once', async () => {
    renderShell(AppShell, { path: '/somewhere' });
    const dialog = await openPalette();
    await act(async () => fireEvent.click(rowOf(dialog, 'Open orders')));
    expect(location()).toBe('/orders');
    expect(screen.queryByTestId('unsaved-changes-stay')).toBeNull();
  });
});
