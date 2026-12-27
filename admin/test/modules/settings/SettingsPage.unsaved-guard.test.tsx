import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Link, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import type { SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import en from '../../../../packages/modules/_i18n/i18n/en.json';

/**
 * A change staged on the Settings screen ("Save 1 change") was dropped without
 * a word on a link to another screen and on a reload. The screen now asks with
 * the admin's unsaved-changes guard, as every other editor does: Stay keeps the
 * draft, Discard drops it and goes, Save and continue goes only once the save
 * went through. Switching "Editing for" with a draft asks once, through the same
 * guard, never twice.
 */

function textSetting(): SettingDto {
  return {
    id: '00000000-0000-4000-8000-000000000901',
    code: 'fixture_mod.timezone',
    name: 'Report time zone',
    description: null,
    valueType: 'string',
    ownerModule: 'fixture_mod',
    salesChannelCodes: [],
    defaultValue: 'UTC',
    globalValue: 'UTC',
    valuesByChannel: [],
    version: '2026-12-25T00:00:00.000Z',
    editable: true,
  } as SettingDto;
}

const listSpy = vi.fn(async (): Promise<{ groups: SettingGroupDto[] }> => ({
  groups: [
    {
      id: '00000000-0000-4000-8000-000000000902',
      code: 'fixture',
      name: 'Fixture',
      ownerModule: 'fixture_mod',
      isSystemProtected: false,
      salesChannelCodes: [],
      settings: [textSetting()],
    },
  ] as SettingGroupDto[],
}));
const setValueSpy = vi.fn(async () => textSetting());

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: () => listSpy(),
    setValue: (...args: unknown[]) => setValueSpy(...(args as [])),
    getByCode: async () => textSetting(),
    resetValues: async () => undefined,
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      get: vi.fn(async () => ({ items: [{ id: 'ch-1', code: 'web', name: { 'en-US': 'Web store' } }] })),
    },
  };
});

const { adminSession, modulePresence, withSession } = await import('../../helpers/render-with-session');
const { SettingsPage } = await import('../../../../packages/modules/settings/src/admin/pages/SettingsPage');

const BUNDLE = {
  core: en as Record<string, string>,
  ...passthroughBundle('settings', [
    'page.title',
    'search.placeholder',
    'search.shortcut',
    'search.noResults',
    'context.label',
    'context.allChannels',
    'context.empty',
    'context.globalOverrideSet',
    'context.channelOverride',
    'context.discardOnSwitch',
    'groups.expandAll',
    'groups.collapseAll',
    'state.loading',
    'actions.reset',
    'actions.resetToDefault',
    'actions.discard',
    'actions.saveAll',
    'actions.saveChanges.one',
    'actions.saveChanges.other',
    'editor.globalPrefix',
    'editor.savedNotice',
  ]),
};

function Where(): ReactNode {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderPage() {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <>
            <Where />
            <Link to="/orders">Orders</Link>
            <Routes>
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/orders" element={null} />
            </Routes>
          </>
        ),
      },
    ],
    { initialEntries: ['/settings'] },
  );
  renderWithI18n(
    withSession(<RouterProvider router={router} />, {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['settings', 'fixture_mod'] }),
    }),
    BUNDLE,
  );
}

async function field(): Promise<HTMLInputElement> {
  return (await screen.findByDisplayValue('UTC')) as HTMLInputElement;
}

async function stageChange(): Promise<HTMLInputElement> {
  const input = await field();
  fireEvent.change(input, { target: { value: 'Europe/Warsaw' } });
  await screen.findAllByRole('button', { name: 'actions.saveChanges.one' });
  return input;
}

const where = (): string => screen.getByTestId('where').textContent ?? '';
const leaveDialog = () => screen.queryByRole('dialog', { name: en['form.unsavedChanges.title'] });

async function clickOrders(): Promise<void> {
  await act(async () => fireEvent.click(screen.getByRole('link', { name: 'Orders' })));
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ modules: [], degraded: false, surfaceFlags: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setValueSpy.mockReset();
  setValueSpy.mockImplementation(async () => textSetting());
});

describe('Settings — a staged change and leaving the screen', () => {
  it('leaves at once while nothing is staged', async () => {
    renderPage();
    await field();
    await clickOrders();
    expect(where()).toBe('/orders');
    expect(leaveDialog()).toBeNull();
  });

  it('asks before a link leaves a staged change; Stay keeps the screen and the draft', async () => {
    renderPage();
    const input = await stageChange();
    await clickOrders();
    expect(leaveDialog()).not.toBeNull();
    expect(where()).toBe('/settings');
    fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.stay'] }));
    expect(leaveDialog()).toBeNull();
    expect(where()).toBe('/settings');
    expect(input.value).toBe('Europe/Warsaw');
    expect(setValueSpy).not.toHaveBeenCalled();
  });

  it('Discard drops the draft and goes, saving nothing', async () => {
    renderPage();
    await stageChange();
    await clickOrders();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.discard'] })));
    await waitFor(() => expect(where()).toBe('/orders'));
    expect(setValueSpy).not.toHaveBeenCalled();
  });

  it('Save and continue saves the staged change, then goes', async () => {
    renderPage();
    await stageChange();
    await clickOrders();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.save'] })));
    await waitFor(() => expect(where()).toBe('/orders'));
    expect(setValueSpy).toHaveBeenCalledTimes(1);
    expect(setValueSpy.mock.calls[0]).toEqual([
      'fixture_mod.timezone',
      expect.objectContaining({ scope: 'all', value: 'Europe/Warsaw' }),
    ]);
  });

  it('a save the server refuses keeps the operator on the screen with the draft', async () => {
    setValueSpy.mockImplementation(async () => {
      throw new Error('refused');
    });
    renderPage();
    const input = await stageChange();
    await clickOrders();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.save'] })));
    await waitFor(() => expect(leaveDialog()).toBeNull());
    expect(where()).toBe('/settings');
    expect(input.value).toBe('Europe/Warsaw');
  });

  it('a reload is asked about only while a change is staged', async () => {
    renderPage();
    await field();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    await stageChange();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  });

  it('switching "Editing for" with a staged change asks once, in the same dialog', async () => {
    const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();
    await stageChange();
    const select = screen.getByLabelText('context.label') as HTMLSelectElement;
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    await act(async () => fireEvent.change(select, { target: { value: 'web' } }));
    expect(nativeConfirm).not.toHaveBeenCalled();
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toHaveTextContent('context.discardOnSwitch');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.stay'] })));
    expect(select.value).toBe('');
    expect(screen.getByDisplayValue('Europe/Warsaw')).toBeTruthy();
  });

  it('Discard on the "Editing for" question switches, and drops the draft', async () => {
    renderPage();
    await stageChange();
    const select = screen.getByLabelText('context.label') as HTMLSelectElement;
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    await act(async () => fireEvent.change(select, { target: { value: 'web' } }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.discard'] })));
    await waitFor(() => expect(select.value).toBe('web'));
    expect(screen.queryByRole('button', { name: 'actions.saveChanges.one' })).toBeNull();
    expect(setValueSpy).not.toHaveBeenCalled();
  });
});
