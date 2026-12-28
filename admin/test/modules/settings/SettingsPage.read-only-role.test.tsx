import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { SettingDto } from '@endora-commerce/contracts';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import settingsEn from '../../../../packages/modules/settings/i18n/en.json';
import settingsPl from '../../../../packages/modules/settings/i18n/pl.json';

/**
 * Issue #3238 — saving or resetting a setting takes `settings:write`, and the
 * owning module's code where the setting declares one. A role holding the
 * owning module's code without `settings:write` reads the Settings screen and
 * changes nothing on it: every row is locked, the screen says so once at the
 * top, a typed key has no effect, and with nothing staged there is no save bar
 * and nothing for the leave dialog to ask about. A locked text field stays
 * focusable and readable. A role holding both codes sees the screen as before.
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

// The owning module's code is held, so the list marks the row editable.
const boardFields = setting({
  id: '00000000-0000-4000-8000-000000000002',
  code: 'demo.board_fields',
  name: 'Board fields',
  valueType: 'string',
  defaultValue: 'title',
  editable: true,
});
const flag = setting({ code: 'demo.flag', name: 'Demo flag' });
// A switched-off module's row: not editable, and not for want of a permission.
const moduleOff = setting({
  id: '00000000-0000-4000-8000-000000000003',
  code: 'demo.archived_note',
  name: 'Archived note',
  valueType: 'string',
  defaultValue: 'kept',
  editable: false,
});
// A row locked for want of the owning module's own permission.
const ownerLocked = setting({
  id: '00000000-0000-4000-8000-000000000004',
  code: 'demo.owner_note',
  name: 'Owner note',
  valueType: 'string',
  defaultValue: 'owned',
  editable: false,
  missingWritePermission: 'demo:configure_more',
});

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
          settings: [boardFields, flag, moduleOff, ownerLocked],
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

const en = settingsEn as Record<string, string>;
const pl = settingsPl as Record<string, string>;

function copy(key: string): string {
  const value = en[key];
  if (!value) throw new Error(`settings/i18n/en.json carries no "${key}"`);
  return value;
}

function bundle(): Bundle {
  return { ...shippedCoreBundle('en'), settings: en };
}

function renderPage(permissions: readonly string[]): void {
  const ui: ReactElement = withSession(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: ['settings', 'demo'] }),
    },
  );
  renderWithI18n(ui, bundle(), { language: 'en' });
}

const READER = ['settings:read', 'demo:configure'];

/** The row a setting's control sits in. */
function rowOf(control: HTMLElement): HTMLElement {
  const row = control.closest<HTMLElement>('div.relative.py-3');
  if (!row) throw new Error('the control sits in no setting row');
  return row;
}
const WRITER = ['settings:read', 'settings:write', 'demo:configure'];

describe('SettingsPage — a role without settings:write (issue #3238)', () => {
  it('says once, at the top, that the settings can be viewed and not changed', async () => {
    renderPage(READER);
    await screen.findByRole('textbox', { name: 'Board fields' });
    expect(screen.getAllByText(copy('page.readOnly'))).toHaveLength(1);
  });

  it('ships the notice in Polish too', () => {
    expect(pl['page.readOnly']).toBeDefined();
    expect(pl['page.readOnly']).not.toBe(en['page.readOnly']);
  });

  it('keeps a locked text field focusable and readable, and typing changes nothing', async () => {
    const user = userEvent.setup();
    renderPage(READER);
    const field = (await screen.findByRole('textbox', { name: 'Board fields' })) as HTMLInputElement;
    expect(field).toHaveAttribute('readonly');
    expect(field).not.toBeDisabled();
    expect(field.value).toBe('title');
    await user.click(field);
    expect(field).toHaveFocus();
    await user.type(field, 'x');
    expect(field.value).toBe('title');
  });

  it('describes the locked field by the notice', async () => {
    renderPage(READER);
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    expect(field).toHaveAccessibleDescription(expect.stringContaining(copy('page.readOnly')));
  });

  it('offers no toggle and no reset', async () => {
    renderPage(READER);
    expect(await screen.findByRole('switch', { name: 'Demo flag' })).toBeDisabled();
    for (const reset of screen.getAllByRole('button', { name: new RegExp(copy('actions.reset')) })) {
      expect(reset).toBeDisabled();
    }
  });

  it('stages nothing: no save bar after a key press or a click on the toggle', async () => {
    const user = userEvent.setup();
    renderPage(READER);
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    await user.type(field, 'x');
    await user.click(screen.getByRole('switch', { name: 'Demo flag' }));
    expect(screen.queryByRole('region')).toBeNull();
    expect(document.querySelector('[data-dirty="true"]')).toBeNull();
  });

  it('reads at full contrast: a row locked for want of settings:write is not faded', async () => {
    renderPage(READER);
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    expect(rowOf(field).className).not.toMatch(/opacity-/);
    expect(rowOf(screen.getByRole('switch', { name: 'Demo flag' })).className).not.toMatch(/opacity-/);
    expect(rowOf(screen.getByRole('textbox', { name: 'Owner note' })).className).not.toMatch(/opacity-/);
  });

  it("still fades a switched-off module's row", async () => {
    renderPage(READER);
    const field = await screen.findByRole('textbox', { name: 'Archived note' });
    expect(rowOf(field).className).toMatch(/opacity-70/);
  });
});

describe('SettingsPage — a role with settings:write and the owning module code', () => {
  it('shows no read-only notice', async () => {
    renderPage(WRITER);
    await screen.findByRole('textbox', { name: 'Board fields' });
    expect(screen.queryByText(copy('page.readOnly'))).toBeNull();
  });

  it('edits and stages as before', async () => {
    const user = userEvent.setup();
    renderPage(WRITER);
    const field = (await screen.findByRole('textbox', { name: 'Board fields' })) as HTMLInputElement;
    expect(field).not.toHaveAttribute('readonly');
    await user.type(field, 'x');
    expect(field.value).toBe('titlex');
    await waitFor(() => expect(screen.getByRole('region')).toBeInTheDocument());
    expect(screen.getByRole('switch', { name: 'Demo flag' })).not.toBeDisabled();
  });

  it("fades only a switched-off module's row", async () => {
    renderPage(WRITER);
    const field = await screen.findByRole('textbox', { name: 'Board fields' });
    expect(rowOf(field).className).not.toMatch(/opacity-/);
    expect(rowOf(screen.getByRole('textbox', { name: 'Owner note' })).className).not.toMatch(/opacity-/);
    expect(rowOf(screen.getByRole('textbox', { name: 'Archived note' })).className).toMatch(/opacity-70/);
  });
});
