import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { SettingDto, SettingGroupDto } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';

/**
 * Issue #349, E-349-1 — switching `mfa.admin.totp_enforced` on signs out every
 * administrator without a second factor, so the Settings screen asks first, as
 * the role screen does for a role's box. What to ask comes from the owning
 * module through the read (`confirmation`), translated from its bundle at
 * `settingLabels.<code>.confirmation.<token>` with the read's `params`, and the
 * API's sentence otherwise. The screen asks only when the draft is the value
 * the confirmation names; declining saves nothing.
 *
 * The count is the one in force **at save time** (architect ruling on #967):
 * the setting is re-read just before asking, and the question is built from
 * that read's `confirmation`; a re-read with none saves without asking. After
 * an accepted save the screen says, without a count, what is happening, from
 * `settingLabels.<code>.confirmed.<token>`.
 */

function flag(confirmation?: SettingDto['confirmation']): SettingDto {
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
    ...(confirmation ? { confirmation } : {}),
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
const setValueSpy = vi.fn(async () => ({}) as SettingDto);
const getByCodeSpy = vi.fn<(code: string) => Promise<SettingDto>>();

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: {
    list: () => listSpy(),
    setValue: (...args: unknown[]) => setValueSpy(...(args as [])),
    getByCode: (code: string) => getByCodeSpy(code),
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
      get: vi.fn(async () => ({ items: [] })),
    },
  };
});

const { adminSession, modulePresence, withSession } = await import(
  '../../helpers/render-with-session'
);
const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { SettingsPage } = await import(
  '../../../../packages/modules/settings/src/admin/pages/SettingsPage'
);

const bundle = {
  ...passthroughBundle('settings', [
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
  ]),
  fixture_mod: {
    'settingLabels.fixture_mod.enforced.confirmation.signs_out':
      'Wylogowani zostaną administratorzy: {count}. Kontynuować?',
    'settingLabels.fixture_mod.enforced.confirmed.signs_out':
      'Trwa wylogowywanie administratorów bez weryfikacji dwuetapowej.',
  },
};

function renderPage(): void {
  const ui: ReactElement = (
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>
  );
  renderWithI18n(
    withSession(ui, {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['settings', 'fixture_mod'] }),
    }),
    bundle,
  );
}

const CONFIRMATION = {
  whenValue: true,
  code: 'signs_out',
  message: 'Administrators will be signed out: 2. Continue?',
  params: { count: 2 },
};

async function switchOnAndSave(): Promise<void> {
  // Issue #1479 — the boolean setting is a switch, staged until the Save.
  const toggle = await screen.findByRole('switch', { name: 'Enforced' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.one' }));
}

// A saved write re-reads the presence payload (R-11); every case answers it, and the last
// describe counts the reads.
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
  listSpy.mockReset();
  getByCodeSpy.mockReset();
  setValueSpy.mockClear();
});

describe('SettingsPage — a write the owning module asks to confirm', () => {
  it('asks with the count read at save time, then saves and says sign-out is under way', async () => {
    listSpy.mockResolvedValue(listOf(flag(CONFIRMATION)));
    // Between the screen's read and the save, two more administrators appeared.
    getByCodeSpy.mockResolvedValue(flag({ ...CONFIRMATION, params: { count: 4 } }));
    renderPage();
    await switchOnAndSave();
    const dialog = await answerConfirm(true);
    expect(dialog).toHaveTextContent('Wylogowani zostaną administratorzy: 4. Kontynuować?');
    await waitFor(() => expect(setValueSpy).toHaveBeenCalled());
    expect(getByCodeSpy).toHaveBeenCalledWith('fixture_mod.enforced');
    expect(
      await screen.findByText('Trwa wylogowywanie administratorów bez weryfikacji dwuetapowej.'),
    ).toBeTruthy();
  });

  it('saves without asking when the save-time read carries no confirmation', async () => {
    listSpy.mockResolvedValue(listOf(flag(CONFIRMATION)));
    getByCodeSpy.mockResolvedValue(flag());
    renderPage();
    await switchOnAndSave();
    await waitFor(() => expect(setValueSpy).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.queryByText('Trwa wylogowywanie administratorów bez weryfikacji dwuetapowej.'),
    ).toBeNull();
  });

  it('saves nothing when the operator declines', async () => {
    listSpy.mockResolvedValue(listOf(flag(CONFIRMATION)));
    getByCodeSpy.mockResolvedValue(flag(CONFIRMATION));
    renderPage();
    await switchOnAndSave();
    await answerConfirm(false);
    expect(setValueSpy).not.toHaveBeenCalled();
  });

  it('asks nothing, and reads nothing more, when the screen read carries no confirmation', async () => {
    listSpy.mockResolvedValue(listOf(flag()));
    renderPage();
    await switchOnAndSave();
    await waitFor(() => expect(setValueSpy).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getByCodeSpy).not.toHaveBeenCalled();
  });
});

/**
 * `specs/209-quote-led-crm/` R-11 — a setting declared `surfaceFlag: true` travels on the presence
 * payload, so a saved write re-reads that payload and the sidebar and palette follow it without a
 * reload. A declined write reads nothing.
 */
describe('SettingsPage — the presence payload is re-read after a write', () => {
  const presenceReads = (spy: ReturnType<typeof vi.fn>): number =>
    spy.mock.calls.filter(([url]) => String(url).endsWith('/api/v1/admin/module-presence')).length;

  function stubFetch(): ReturnType<typeof vi.fn> {
    const spy = vi.fn(async () =>
      new Response(JSON.stringify({ modules: [], degraded: false, surfaceFlags: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', spy);
    return spy;
  }

  it('re-reads it once the save lands', async () => {
    const fetchSpy = stubFetch();
    listSpy.mockResolvedValue(listOf(flag()));
    renderPage();
    await switchOnAndSave();
    await waitFor(() => expect(setValueSpy).toHaveBeenCalled());
    await waitFor(() => expect(presenceReads(fetchSpy)).toBe(1));
  });

  it('reads nothing when the operator declines', async () => {
    const fetchSpy = stubFetch();
    listSpy.mockResolvedValue(listOf(flag(CONFIRMATION)));
    getByCodeSpy.mockResolvedValue(flag(CONFIRMATION));
    renderPage();
    await switchOnAndSave();
    await answerConfirm(false);
    expect(presenceReads(fetchSpy)).toBe(0);
  });
});

describe('SettingsPage — two settings judged together (#3920)', () => {
  const two = (): { groups: SettingGroupDto[] } => {
    const list = listOf(flag());
    const second = { ...flag(), id: '00000000-0000-4000-8000-000000000351', code: 'fixture_mod.list', name: 'List' } as SettingDto;
    list.groups[0]!.settings.push(second);
    return list;
  };
  const refusal = () =>
    new ApiError(422, { error: { code: 'FULFILMENT_WAREHOUSE_ORDER_REQUIRED', message: 'A list is needed.', requestId: 'r' } } as never);
  const saveBoth = async () => {
    listSpy.mockResolvedValue(two());
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: 'Enforced' }));
    fireEvent.click(await screen.findByRole('switch', { name: 'List' }));
    fireEvent.click(await screen.findByRole('button', { name: 'actions.saveChanges.other' }));
  };
  const saved = () => (setValueSpy.mock.calls as unknown[][]).map(([code]) => code);

  it('tries a refused setting once more after the other one is saved', async () => {
    setValueSpy.mockRejectedValueOnce(refusal());
    await saveBoth();
    await waitFor(() => expect(saved()).toEqual(['fixture_mod.enforced', 'fixture_mod.list', 'fixture_mod.enforced']));
    await waitFor(() => expect(listSpy.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByText('A list is needed.')).toBeNull();
  });

  it('shows the refusal, and tries nothing again, when no other setting was saved', async () => {
    setValueSpy.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
    await saveBoth();
    expect((await screen.findAllByText('A list is needed.')).length).toBeGreaterThan(0);
    expect(saved()).toHaveLength(2);
  });
});
