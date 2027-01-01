import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';

/**
 * The Settings page drew a save bar of its own, fixed across the whole window, so on a desktop it
 * lay over the foot of the sidebar: the signed-in account and *Sign out* could not be reached while
 * a change was unsaved. It is the kit's `StickyFormActions` now, which stays inside the page's
 * column from 1024 px.
 */
const SETTING = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'fixture_mod.flag',
  name: 'Flag',
  description: null,
  valueType: 'boolean',
  ownerModule: 'fixture_mod',
  salesChannelCodes: [],
  defaultValue: false,
  globalValue: false,
  valuesByChannel: [],
  version: '2026-11-08T00:00:00.000Z',
  editable: true,
} as unknown as SettingDto;
const GROUPS = [
  {
    id: '00000000-0000-4000-8000-000000000002',
    code: 'fixture',
    name: 'Fixture',
    ownerModule: 'fixture_mod',
    isSystemProtected: false,
    salesChannelCodes: [],
    settings: [SETTING],
  },
] as unknown as SettingGroupDto[];

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: { list: async () => ({ groups: GROUPS }) },
}));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ items: [] })) } };
});

const { adminSession, modulePresence, withSession } = await import('../../helpers/render-with-session');
const { SettingsPage } = await import('../../../../packages/modules/settings/src/admin/pages/SettingsPage');

const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('settings', 'en') };
const bar = (): HTMLElement | null => document.querySelector('[data-slot="sticky-form-actions"]');

describe('the save bar of the Settings page', () => {
  afterEach(() => vi.clearAllMocks());

  it('is the kit bar, which stays in the page column on a desktop, and holds Discard and Save', async () => {
    const { container } = renderWithI18n(
      withSession(
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>,
        { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['settings', 'fixture_mod'] }) },
      ),
      BUNDLE,
    );
    const flag = await screen.findByRole('switch');
    expect(bar()).toBeNull();
    fireEvent.click(flag);

    expect(bar()).toHaveAttribute('data-desktop', 'sticky');
    // The landmark around it has no box: a box would confine the sticky bar to itself.
    expect(screen.getByRole('region', { name: '1 unsaved change' })).toHaveClass('contents');
    expect(container.querySelector('.fixed')).toBeNull();
    const t = BUNDLE.settings as Record<string, string>;
    expect(within(bar()!).getByText('1 unsaved change')).toBeInTheDocument();
    expect(within(bar()!).getByRole('button', { name: t['actions.saveChanges.one']!.replace('{count}', '1') })).toBeEnabled();
    fireEvent.click(within(bar()!).getByRole('button', { name: t['actions.discard']! }));
    expect(bar()).toBeNull();
  });
});
