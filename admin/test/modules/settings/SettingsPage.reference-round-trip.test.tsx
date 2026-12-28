import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import type { AdminZoneProps, SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * `specs/208-quote-line-editing/` (Q-17) — the page's round trip for a reference `string_list`:
 * the stored list reaches the `settings.setting.input` contribution as that list, what the
 * contribution reports becomes the draft, and the page's one Save sends an array — never the
 * comma-split text a plain `string_list` is edited as.
 */

function Probe(props: AdminZoneProps<'settings.setting.input'>): ReactNode {
  return (
    <div>
      <pre data-testid="probe-value">{JSON.stringify(props.value)}</pre>
      <button type="button" onClick={() => props.onChange(['size', 'colour, with comma', 'weight'])}>
        probe-change
      </button>
    </div>
  );
}

const contribution: AdminContributions = {
  zones: [
    zoneComponent('settings.setting.input', () => Promise.resolve({ default: Probe }), {
      match: { referenceSource: 'demo_source.thing' },
    }),
  ],
};

const SETTING = {
  id: '00000000-0000-4000-8000-000000000208',
  code: 'fixture_mod.columns',
  name: 'Columns',
  description: null,
  valueType: 'string_list',
  ownerModule: 'fixture_mod',
  salesChannelCodes: [],
  defaultValue: [],
  globalValue: ['colour', 'size'],
  valuesByChannel: [],
  version: '2026-12-11T00:00:00.000Z',
  editable: true,
  referenceSource: 'demo_source.thing',
  referenceFilter: null,
} as SettingDto;

const listSpy = vi.fn(async () => ({
  groups: [
    {
      id: '00000000-0000-4000-8000-000000000209',
      code: 'fixture',
      name: 'Fixture',
      ownerModule: 'fixture_mod',
      isSystemProtected: false,
      salesChannelCodes: [],
      settings: [SETTING],
    },
  ] as SettingGroupDto[],
}));
const setValueSpy = vi.fn(async () => SETTING);

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: () => listSpy(),
    setValue: (...args: unknown[]) => setValueSpy(...(args as [])),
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
  'context.globalOverrideSet',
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

afterEach(() => {
  setValueSpy.mockClear();
});

describe('SettingsPage — a reference string_list round trip', () => {
  it('hands the stored list to the contribution and saves what it reports as an array', async () => {
    renderPage();
    expect((await screen.findByTestId('probe-value')).textContent).toBe('["colour","size"]');

    fireEvent.click(screen.getByRole('button', { name: 'probe-change' }));
    expect(screen.getByTestId('probe-value').textContent).toBe('["size","colour, with comma","weight"]');
    fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.one' }));

    await waitFor(() => expect(setValueSpy).toHaveBeenCalled());
    expect(setValueSpy).toHaveBeenCalledWith(
      'fixture_mod.columns',
      expect.objectContaining({ value: ['size', 'colour, with comma', 'weight'] }),
    );
  });
});
