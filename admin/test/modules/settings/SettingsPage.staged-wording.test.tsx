import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import settingsPl from '../../../../packages/modules/settings/i18n/pl.json';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3260 — on a Polish Settings screen the banner of a refused save had a button in English,
 * and the badge on a group with staged edits was worded as the save bar's button, "Zapisz 1 zmianę",
 * although it saves nothing. Read with the module's own Polish bundle.
 */

function flag(): SettingDto {
  return {
    id: '00000000-0000-4000-8000-000000000349',
    code: 'fixture_mod.enforced',
    name: 'Enforced',
    description: null,
    valueType: 'boolean',
    ownerModule: 'fixture_mod',
    salesChannelCodes: [],
    defaultValue: false,
    globalValue: false,
    valuesByChannel: [],
    version: '2026-11-08T00:00:00.000Z',
    editable: true,
  } as SettingDto;
}

function listOf(setting: SettingDto): { groups: SettingGroupDto[] } {
  return {
    groups: [
      {
        id: '00000000-0000-4000-8000-000000000350',
        code: 'fixture',
        name: 'Fixture',
        ownerModule: 'fixture_mod',
        isSystemProtected: false,
        salesChannelCodes: [],
        settings: [setting],
      },
    ],
  } as { groups: SettingGroupDto[] };
}

const listSpy = vi.fn<() => Promise<{ groups: SettingGroupDto[] }>>();
const setValueSpy = vi.fn<() => Promise<SettingDto>>();

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: () => listSpy(),
    setValue: () => setValueSpy(),
    getByCode: async () => flag(),
    resetValues: async () => undefined,
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ items: [] })) } };
});

const { adminSession, modulePresence, withSession } = await import('../../helpers/render-with-session');
const { SettingsPage } = await import('../../../../packages/modules/settings/src/admin/pages/SettingsPage');

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ modules: [], degraded: false, surfaceFlags: {} }), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
  listSpy.mockResolvedValue(listOf(flag()));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  listSpy.mockReset();
  setValueSpy.mockReset();
});

async function stageOne(): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['settings', 'fixture_mod'] }) },
    ),
    { ...shippedCoreBundle('pl'), settings: settingsPl },
    { language: 'pl' },
  );
  fireEvent.click(await screen.findByRole('switch', { name: 'Enforced' }));
}

describe('SettingsPage — the wording of staged edits and of a refused save', () => {
  it('says how many edits are not saved, and keeps the save wording for the button', async () => {
    await stageOne();
    // The group's badge, and the status text of the save bar.
    expect(await screen.findAllByText('1 niezapisana zmiana')).toHaveLength(2);
    expect(screen.getByRole('region', { name: '1 niezapisana zmiana' })).toBeInTheDocument();
    expect(screen.getAllByText('Zapisz 1 zmianę')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Zapisz 1 zmianę' })).toBeInTheDocument();
  });

  it('offers the refresh in the administrator’s language, and reads the settings again', async () => {
    setValueSpy.mockRejectedValue(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'conflict' } }));
    await stageOne();
    fireEvent.click(await screen.findByRole('button', { name: 'Zapisz 1 zmianę' }));
    const refresh = await screen.findByRole('button', { name: 'Odśwież' });
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    const reads = listSpy.mock.calls.length;
    fireEvent.click(refresh);
    await vi.waitFor(() => expect(listSpy.mock.calls.length).toBeGreaterThan(reads));
  });

  it('drops the refusal of a value once it is saved (#3869)', async () => {
    setValueSpy.mockRejectedValueOnce(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Odmowa.' } }));
    setValueSpy.mockResolvedValue(flag());
    await stageOne();
    fireEvent.click(await screen.findByRole('button', { name: 'Zapisz 1 zmianę' }));
    expect(await screen.findByText('Odmowa.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Zapisz 1 zmianę' }));
    expect(await screen.findByText('Zapisano ustawień: 1.')).toBeInTheDocument();
    expect(screen.queryByText('Odmowa.')).toBeNull();
  });

  it('names an empty default value in words (#3869)', async () => {
    listSpy.mockResolvedValue(listOf({ ...flag(), valueType: 'string', defaultValue: '', globalValue: 'x' } as SettingDto));
    renderWithI18n(
      withSession(
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>,
        { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['settings', 'fixture_mod'] }) },
      ),
      { settings: settingsPl },
      { language: 'pl' },
    );
    expect((await screen.findByText('Domyślnie:', { exact: false })).textContent).toContain('Domyślnie: puste');
  });
});
