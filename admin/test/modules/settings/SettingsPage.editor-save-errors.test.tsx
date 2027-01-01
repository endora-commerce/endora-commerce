import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import type { AdminZoneProps, SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * Issue #3777 — the page's round trip for a structured setting edited through
 * `settings.setting.editor`: what the editor reports is saved by the page's one
 * Save as the object, and a save the owning module refuses with `422
 * VALIDATION_FAILED` hands its `details[].path` back to the editor, keyed by
 * path, until a save goes through.
 */

function Probe(props: AdminZoneProps<'settings.setting.editor'>): ReactNode {
  return (
    <div>
      <pre data-testid="probe-errors">{JSON.stringify(props.errors)}</pre>
      <button type="button" onClick={() => props.onChange({ name: 'Returns desk', city: 'Warszawa' })}>
        probe-change
      </button>
    </div>
  );
}

const contribution: AdminContributions = {
  zones: [
    zoneComponent('settings.setting.editor', () => Promise.resolve({ default: Probe }), {
      match: { settingCode: 'fixture_mod.address' },
    }),
  ],
};

const SETTING = {
  id: '00000000-0000-4000-8000-000000003777',
  code: 'fixture_mod.address',
  name: 'Address',
  description: null,
  valueType: 'json',
  ownerModule: 'fixture_mod',
  salesChannelCodes: [],
  defaultValue: {},
  globalValue: null,
  valuesByChannel: [],
  version: '2026-12-31T00:00:00.000Z',
  editable: true,
  referenceSource: null,
  referenceFilter: null,
} as SettingDto;

const listSpy = vi.fn(async () => ({
  groups: [
    {
      id: '00000000-0000-4000-8000-000000003778',
      code: 'fixture',
      name: 'Fixture',
      ownerModule: 'fixture_mod',
      isSystemProtected: false,
      salesChannelCodes: [],
      settings: [SETTING],
    },
  ] as SettingGroupDto[],
}));
const setValueSpy = vi.fn<(code: string, body: unknown) => Promise<SettingDto>>(async () => SETTING);

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: () => listSpy(),
    setValue: (code: string, body: unknown) => setValueSpy(code, body),
    getByCode: async () => SETTING,
    resetValues: async () => undefined,
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ items: [] })) } };
});

const { adminSession, modulePresence, withSession } = await import('../../helpers/render-with-session');
const { SettingsPage } = await import('../../../../packages/modules/settings/src/admin/pages/SettingsPage');

const bundle = passthroughBundle('settings', [
  'page.title',
  'search.placeholder',
  'search.shortcut',
  'search.noResults',
  'context.label',
  'context.allChannels',
  'context.empty',
  'groups.expandAll',
  'groups.collapseAll',
  'state.loading',
  'actions.reset',
  'actions.resetToDefault',
  'actions.discard',
  'actions.saveAll',
  'actions.saveChanges.one',
  'actions.saveChanges.other',
  'editor.savedNotice',
]);

function renderPage(): void {
  const ui: ReactElement = (
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>
  );
  renderWithI18n(
    withSession(ui, {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['settings', 'fixture_mod', 'blog'] }),
      contributions: [{ moduleId: 'blog', contributions: contribution }],
    }),
    bundle,
  );
}

function refused(): ApiError {
  return new ApiError(422, {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'The return address is not valid: street (Required), postalCode (Required), countryCode (Required).',
      details: [
        { path: 'street', issue: 'Required' },
        { path: 'postalCode', issue: 'Required' },
        { path: 'countryCode', issue: 'Required' },
      ],
    },
  });
}

afterEach(() => {
  setValueSpy.mockReset();
  setValueSpy.mockImplementation(async () => SETTING);
});

describe('SettingsPage — a structured setting edited through its editor', () => {
  it('saves the object, hands a refused save’s paths to the editor, and drops them once a save goes through', async () => {
    renderPage();
    expect((await screen.findByTestId('probe-errors')).textContent).toBe('{}');

    setValueSpy.mockImplementationOnce(async () => {
      throw refused();
    });
    fireEvent.click(screen.getByRole('button', { name: 'probe-change' }));
    fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.one' }));

    await waitFor(() =>
      expect(screen.getByTestId('probe-errors').textContent).toBe(
        JSON.stringify({ street: 'Required', postalCode: 'Required', countryCode: 'Required' }),
      ),
    );
    expect(setValueSpy).toHaveBeenCalledWith(
      'fixture_mod.address',
      expect.objectContaining({ scope: 'all', value: { name: 'Returns desk', city: 'Warszawa' } }),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.one' }));
    await waitFor(() => expect(setValueSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('probe-errors').textContent).toBe('{}'));
  });

  it('drops them when the changes are discarded', async () => {
    renderPage();
    setValueSpy.mockImplementationOnce(async () => {
      throw refused();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'probe-change' }));
    fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.one' }));
    await waitFor(() => expect(screen.getByTestId('probe-errors').textContent).not.toBe('{}'));

    fireEvent.click(screen.getByRole('button', { name: 'actions.discard' }));
    await waitFor(() => expect(screen.getByTestId('probe-errors').textContent).toBe('{}'));
  });
});
