import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { SettingDto } from '@endora-commerce/contracts';
import type { Bundle, SupportedAdminLanguage } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import settingsEn from '../../../../packages/modules/settings/i18n/en.json';
import settingsPl from '../../../../packages/modules/settings/i18n/pl.json';

/**
 * A setting can declare the owning module's permission for changing it. On the
 * generic Settings screen a caller without that permission gets the row
 * read-only, with a line naming the permission to ask for; the
 * module-switched-off sentence the group states is not used for it, because
 * nothing is switched off. A setting the caller may not read is not in the list
 * at all, so there is nothing to render for it.
 */

function setting(overrides: Partial<SettingDto>): SettingDto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'demo.flag',
    name: 'Demo flag',
    description: null,
    valueType: 'boolean',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: false,
    globalValue: null,
    valuesByChannel: [],
    version: '2026-12-01T00:00:00.000Z',
    editable: true,
    activationControl: false,
    ...overrides,
  } as SettingDto;
}

const permissionReadOnly = setting({
  id: '00000000-0000-4000-8000-000000000002',
  code: 'demo.board_fields',
  name: 'Board fields',
  valueType: 'string',
  defaultValue: 'title',
  editable: false,
  missingWritePermission: 'demo:configure',
});
const plain = setting({ code: 'demo.flag', name: 'Demo flag' });

vi.mock('../../../../packages/modules/settings/src/admin/components/SettingsSectionTabs', () => ({
  SettingsSectionTabs: () => null,
}));

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: vi.fn(async () => ({
      groups: [
        {
          code: 'demo',
          name: 'Demo',
          isSystemProtected: false,
          salesChannelCodes: [],
          settings: [permissionReadOnly, plain],
        },
      ],
    })),
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ items: [] })) } };
});

const { adminSession, modulePresence, withSession } = await import(
  '../../helpers/render-with-session'
);
const { SettingsPage } = await import(
  '../../../../packages/modules/settings/src/admin/pages/SettingsPage'
);

function bundleFor(language: SupportedAdminLanguage): Bundle {
  return {
    ...shippedCoreBundle(language),
    settings: (language === 'pl' ? settingsPl : settingsEn) as Record<string, string>,
  };
}

function renderPage(language: SupportedAdminLanguage = 'en'): void {
  const ui: ReactElement = withSession(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['settings:read', 'settings:write'] }),
      presence: modulePresence({ present: ['settings', 'demo'] }),
    },
  );
  renderWithI18n(ui, bundleFor(language), { language });
}

describe('SettingsPage — a setting the caller may read but not change', () => {
  it('renders the row read-only and names the permission it needs', async () => {
    renderPage('en');
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    // Issue #3238 — locked, yet focusable and readable: read-only, not disabled.
    expect(field).toHaveAttribute('readonly');
    expect(field).not.toBeDisabled();
    expect(field).toHaveAccessibleDescription(expect.stringContaining('demo:configure'));
  });

  it('says it in Polish too', async () => {
    renderPage('pl');
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    expect(field).toHaveAccessibleDescription(expect.stringContaining('demo:configure'));
    const key = 'editor.missingWritePermission';
    expect((settingsPl as Record<string, string>)[key]).toBeDefined();
    expect((settingsPl as Record<string, string>)[key]).not.toBe((settingsEn as Record<string, string>)[key]);
  });

  it('does not use the module-switched-off sentence for it', async () => {
    renderPage('en');
    await screen.findByRole('textbox', { name: 'Board fields' });
    expect(screen.queryByText((settingsEn as Record<string, string>)['editor.readOnlyReason']!)).toBeNull();
  });

  it('keeps an ordinary row editable beside it', async () => {
    renderPage('en');
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Demo flag' })).not.toBeDisabled(),
    );
  });
});
