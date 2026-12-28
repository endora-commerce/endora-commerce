// @vitest-environment jsdom
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { CategoryUrlKeysResponse, ScopedWriteOp } from '@endora-commerce/contracts';
import { ApiError, formatDate } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Feature 214, US4 (T040; `specs/214-category-url-keys/contracts/admin-api.md` §2, §3, §3a) — the
 * category panel's URL-key section: the Channel and Channel × language keys of every sales channel
 * as `ScopedField`s, the effective address and where its key comes from, "No longer applies" rows,
 * what the upgrade changed, and the read-only "Former spellings (upgrade)" list.
 *
 * Key edits are staged into the panel's draft through `onStage` — the section saves nothing of its
 * own. The redirect-shadow confirmation of ruling OQ-4a is not here: it comes with T063–T067.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      patch: (...args: unknown[]) => patchSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { CategoryUrlKeysSection } = await import('./CategoryUrlKeysSection.js');
const { categoryWriteBody, channelUrlKeysOf, urlKeyFieldErrors, urlKeyScopeId } = await import('../lib/category-url-keys.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, values: Record<string, string | number> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing catalog key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

const CATEGORY = '33333333-3333-4333-8333-333333333301';
const HOLDER = '33333333-3333-4333-8333-333333333302';
const RETAIL = '11111111-1111-4111-8111-111111111101';
const B2B = '11111111-1111-4111-8111-111111111102';
const RENAME = '44444444-4444-4444-8444-444444444401';
const URL_KEYS = `/api/v1/admin/catalog/categories/${CATEGORY}/url-keys`;

type Data = CategoryUrlKeysResponse['data'];

function keysFixture(overrides: Partial<Data> = {}): Data {
  return {
    globalKey: 'narzedzia',
    channelKeys: [
      { channelId: RETAIL, languageCode: null, key: 'narzedzia-sklep', applies: true },
      { channelId: RETAIL, languageCode: 'pl-PL', key: 'wiertarki', applies: true },
      // The channel no longer offers German: the row still reserves its key.
      { channelId: RETAIL, languageCode: 'de-DE', key: 'bohrer', applies: false },
    ],
    effective: [
      { channelId: B2B, channelCode: 'b2b', languageCode: 'pl-PL', key: 'narzedzia', source: 'global', path: '/c/narzedzia' },
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'en-US', key: 'narzedzia-sklep', source: 'channel', path: '/en/c/narzedzia-sklep' },
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'pl-PL', key: 'wiertarki', source: 'channel_language', path: '/c/wiertarki' },
    ],
    upgradeRenames: [],
    ...overrides,
  };
}

const grammarRename: Data['upgradeRenames'][number] = {
  id: RENAME,
  oldSlug: 'Narzedzia',
  newSlug: 'narzedzia',
  renamedAt: '2026-12-01T10:00:00.000Z',
  reason: 'grammar',
  tie: false,
  legacyRedirect: true,
  legacyRedirectPaths: [
    { channelId: B2B, languageCode: 'pl-PL', path: '/c/narzedzia' },
    { channelId: RETAIL, languageCode: 'en-US', path: '/en/c/narzedzia-sklep' },
  ],
};

interface Harness {
  stages: Array<[string, ScopedWriteOp<string> | undefined]>;
  /** The categories the section asked the panel to open (ruling Q1's link). */
  opened: string[];
}

function renderSection(
  options: {
    canWrite?: boolean;
    errors?: Record<string, string>;
    language?: 'en' | 'pl';
    staged?: Record<string, ScopedWriteOp<string>>;
    /** `false` renders the section without `onOpenCategory`, as a host that cannot navigate. */
    canOpen?: boolean;
  } = {},
): Harness {
  const harness: Harness = { stages: [], opened: [] };
  function Host(): ReactNode {
    const [staged, setStaged] = useState<Record<string, ScopedWriteOp<string>>>(options.staged ?? {});
    return (
      <CategoryUrlKeysSection
        categoryId={CATEGORY}
        globalKey="narzedzia"
        canWrite={options.canWrite ?? true}
        staged={staged}
        onStage={(scopeId, op): void => {
          harness.stages.push([scopeId, op]);
          setStaged((previous) => {
            const next = { ...previous };
            if (op === undefined) delete next[scopeId];
            else next[scopeId] = op;
            return next;
          });
        }}
        errors={options.errors ?? {}}
        {...(options.canOpen === false ? {} : { onOpenCategory: (id: string): void => void harness.opened.push(id) })}
      />
    );
  }
  const language = options.language ?? 'en';
  render(
    <TranslationProvider language={language} initialBundle={{ catalog: language === 'pl' ? plBundle : enBundle }}>
      <Host />
    </TranslationProvider>,
  );
  return harness;
}

async function openSection(language: 'en' | 'pl' = 'en'): Promise<HTMLElement> {
  const bundle = language === 'pl' ? plBundle : enBundle;
  const toggle = await screen.findByRole('button', { name: new RegExp(escape(tr('categories.urlKeys.title', {}, bundle))) });
  // The section opens once its keys are read.
  await waitFor(() => expect(toggle.getAttribute('aria-disabled')).toBeNull());
  await userEvent.click(toggle);
  return toggle;
}

/** The `ScopedField` of a channel language: its input is labelled "Key — <language>". */
function fieldOf(container: HTMLElement, languageName: string): HTMLElement {
  const input = within(container).getByLabelText(tr('categories.urlKeys.languageKey', { language: languageName }));
  return input.closest('[data-field]') as HTMLElement;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

beforeEach(() => {
  getSpy.mockReset().mockResolvedValue({ data: keysFixture() });
  postSpy.mockReset().mockResolvedValue(undefined);
  patchSpy.mockReset();
  putSpy.mockReset();
});
afterEach(() => cleanup());

/** Runs a zero-delay timer at once, so before React has drawn what was read (issue #3498). */
function timersBeforeTheRedraw(): { mockRestore: () => void } {
  const real = globalThis.setTimeout;
  return vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...rest: never[]) => {
    if (delay !== 0) return real(callback, delay, ...rest);
    callback();
    return real(() => undefined, 0);
  }) as never);
}

describe('CategoryUrlKeysSection — layout (US4 scenario 1)', () => {
  it('reads the keys and starts collapsed, with the count of the category’s own keys', async () => {
    renderSection();
    const toggle = await screen.findByRole('button', { name: new RegExp(escape(tr('categories.urlKeys.title'))) });
    expect(getSpy).toHaveBeenCalledWith(URL_KEYS);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Three own keys: the Channel key, the Polish key and the one that no longer applies.
    await waitFor(() => expect(toggle.textContent).toContain(tr('categories.urlKeys.ownCount.other', { count: 3 })));
    expect(screen.queryByLabelText(tr('categories.urlKeys.channelKey'))).toBeNull();
  });

  it('opened, lists a Channel key per channel and a key per channel language, with the address and its source', async () => {
    renderSection();
    const toggle = await openSection();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // Channels by code: b2b, then retail.
    const channelKeys = screen.getAllByLabelText(tr('categories.urlKeys.channelKey'));
    expect(channelKeys).toHaveLength(2);
    const b2b = screen.getByRole('group', { name: 'b2b' });
    const retail = screen.getByRole('group', { name: 'retail' });
    // b2b has no own key: its Channel key shows the URL key, inherited and read-only.
    const b2bChannel = within(b2b).getByLabelText(tr('categories.urlKeys.channelKey')) as HTMLInputElement;
    expect(b2bChannel.value).toBe('narzedzia');
    expect(b2bChannel.readOnly).toBe(true);
    // retail's own Channel key is editable.
    const retailChannel = within(retail).getByLabelText(tr('categories.urlKeys.channelKey')) as HTMLInputElement;
    expect(retailChannel.value).toBe('narzedzia-sklep');
    expect(retailChannel.readOnly).toBe(false);
    // A checkbox per scope says whether it uses the key above.
    expect(within(retail).getAllByRole('checkbox').length).toBeGreaterThanOrEqual(3);
    // Each channel language: its effective address and where the key comes from.
    expect(within(retail).getByText(tr('categories.urlKeys.address', { path: '/en/c/narzedzia-sklep' }))).toBeTruthy();
    expect(within(retail).getByText(tr('categories.urlKeys.address', { path: '/c/wiertarki' }))).toBeTruthy();
    expect(within(b2b).getByText(tr('categories.urlKeys.address', { path: '/c/narzedzia' }))).toBeTruthy();
    expect(within(retail).getByText(tr('categories.urlKeys.source.channel'))).toBeTruthy();
    expect(within(retail).getByText(tr('categories.urlKeys.source.channel_language'))).toBeTruthy();
    expect(within(b2b).getByText(tr('categories.urlKeys.source.global'))).toBeTruthy();
  });

  it('says so when there is no sales channel yet', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ channelKeys: [], effective: [] }) });
    renderSection();
    await openSection();
    expect(screen.getByText(tr('categories.urlKeys.noChannels'))).toBeTruthy();
  });
});

describe('CategoryUrlKeysSection — staging into the panel’s draft (US4 scenarios 2, 3)', () => {
  it('stages a typed key, lower-cased, and saves nothing itself', async () => {
    const harness = renderSection();
    await openSection();
    const retail = screen.getByRole('group', { name: 'retail' });
    const channel = within(retail).getByLabelText(tr('categories.urlKeys.channelKey')) as HTMLInputElement;
    await userEvent.clear(channel);
    await userEvent.type(channel, 'Sklep');
    expect(harness.stages.at(-1)).toEqual([urlKeyScopeId(RETAIL, null), { op: 'set', value: 'sklep' }]);
    expect(postSpy).not.toHaveBeenCalled();
    expect(patchSpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('ticking "use the key above" on an own key stages its removal', async () => {
    const harness = renderSection();
    await openSection();
    const retail = screen.getByRole('group', { name: 'retail' });
    const polish = fieldOf(retail, 'Polish (Poland)');
    await userEvent.click(within(polish).getByRole('checkbox'));
    expect(harness.stages.at(-1)).toEqual([urlKeyScopeId(RETAIL, 'pl-PL'), { op: 'inherit' }]);
  });

  it('a "No longer applies" row is listed and its key can be removed with the Save', async () => {
    const harness = renderSection();
    await openSection();
    const retail = screen.getByRole('group', { name: 'retail' });
    expect(within(retail).getByText(tr('categories.urlKeys.orphan.badge'))).toBeTruthy();
    expect(within(retail).getByText('bohrer')).toBeTruthy();
    await userEvent.click(within(retail).getByRole('button', { name: tr('categories.urlKeys.orphan.removeFor', { key: 'bohrer' }) }));
    expect(harness.stages.at(-1)).toEqual([urlKeyScopeId(RETAIL, 'de-DE'), { op: 'inherit' }]);
    expect(within(retail).getByText(tr('categories.urlKeys.orphan.staged'))).toBeTruthy();
  });

  it('the staged edits become the request’s channelUrlKeys; an emptied own key inherits', () => {
    const staged = {
      [urlKeyScopeId(RETAIL, null)]: { op: 'set', value: 'sklep' },
      [urlKeyScopeId(RETAIL, 'pl-PL')]: { op: 'inherit' },
      [urlKeyScopeId(B2B, 'pl-PL')]: { op: 'empty' },
    } as const;
    expect(channelUrlKeysOf(staged)).toEqual([
      { channelId: RETAIL, languageCode: null, key: 'sklep' },
      { channelId: RETAIL, languageCode: 'pl-PL', key: { inherit: true } },
      { channelId: B2B, languageCode: 'pl-PL', key: { inherit: true } },
    ]);
    // One body builder for create and update; the confirmed shadows ride along when given.
    expect(categoryWriteBody({ slug: 'narzedzia' }, { staged })).toEqual({
      slug: 'narzedzia',
      channelUrlKeys: channelUrlKeysOf(staged),
    });
    expect(categoryWriteBody({ slug: 'narzedzia' }, {})).toEqual({ slug: 'narzedzia' });
    expect(categoryWriteBody({ slug: 'narzedzia' }, { confirmRedirectShadows: ['sklep'] })).toEqual({
      slug: 'narzedzia',
      confirmRedirectShadows: ['sklep'],
    });
  });
});

describe('CategoryUrlKeysSection — refusals at the cell (US4 scenario 4, FR-021)', () => {
  const t = (key: string, params?: Record<string, string>): string => tr(key, params);

  it('maps a 409 CATEGORY_URL_KEY_TAKEN conflict to its cell, naming the holder', () => {
    const err = new ApiError(409, {
      error: {
        code: 'CATEGORY_URL_KEY_TAKEN',
        message: 'taken',
        details: {
          conflicts: [{ channelId: RETAIL, languageCode: 'pl-PL', key: 'wiertarki', heldByCategoryId: HOLDER, heldByCategoryName: 'Elektronarzędzia' }],
        },
      },
    });
    expect(urlKeyFieldErrors(err, t)).toEqual({
      [urlKeyScopeId(RETAIL, 'pl-PL')]: tr('categories.urlKeys.error.taken', { holder: 'Elektronarzędzia', key: 'wiertarki' }),
    });
  });

  it('maps a 409 CATEGORY_SLUG_TAKEN conflict on the Global key to the URL key field', () => {
    const err = new ApiError(409, {
      error: {
        code: 'CATEGORY_SLUG_TAKEN',
        message: 'taken',
        details: {
          slug: 'narzedzia',
          conflicts: [{ channelId: null, languageCode: null, key: 'narzedzia', heldByCategoryId: HOLDER, heldByCategoryName: 'Ogród' }],
        },
      },
    });
    expect(urlKeyFieldErrors(err, t)).toEqual({
      [urlKeyScopeId(null, null)]: tr('categories.urlKeys.error.taken', { holder: 'Ogród', key: 'narzedzia' }),
    });
  });

  it('leaves any other refusal — another 409 included — to the panel’s own error', () => {
    const other = new ApiError(409, { error: { code: 'SOMETHING_ELSE', message: 'no', details: { shadows: [] } } } as never);
    expect(urlKeyFieldErrors(other, t)).toBeNull();
    expect(urlKeyFieldErrors(new Error('network'), t)).toBeNull();
  });

  it('shows a refusal under its cell and opens the section to it', async () => {
    const message = tr('categories.urlKeys.error.taken', { holder: 'Elektronarzędzia', key: 'wiertarki' });
    renderSection({ errors: { [urlKeyScopeId(RETAIL, 'pl-PL')]: message } });
    const toggle = await screen.findByRole('button', { name: new RegExp(escape(tr('categories.urlKeys.title'))) });
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'));
    const retail = screen.getByRole('group', { name: 'retail' });
    const polish = fieldOf(retail, 'Polish (Poland)');
    const input = within(polish).getByRole('textbox');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(within(polish).getByText(message)).toBeTruthy();
  });
});

describe('CategoryUrlKeysSection — what the upgrade changed (ruling OQ-1, OQ-5, US4 scenario 9)', () => {
  it('says the upgrade changed the address, and why', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.notice', { old: 'Narzedzia', new: 'narzedzia' }))).toBeTruthy();
    expect(screen.getByText(tr('categories.urlKeys.upgrade.reason.grammar'))).toBeTruthy();
    expect(screen.queryByText(tr('categories.urlKeys.upgrade.tie'))).toBeNull();
  });

  it('warns that the storefront’s order was undefined on a tie', async () => {
    getSpy.mockResolvedValue({
      data: keysFixture({
        upgradeRenames: [{ ...grammarRename, oldSlug: 'akcesoria', newSlug: 'ogrod-akcesoria', reason: 'duplicate', tie: true, legacyRedirect: false, legacyRedirectPaths: [] }],
      }),
    });
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.reason.duplicate'))).toBeTruthy();
    expect(screen.getByText(tr('categories.urlKeys.upgrade.tie'))).toBeTruthy();
    // Not a former spelling: its old address shows the other category.
    expect(screen.queryByRole('heading', { name: tr('categories.urlKeys.former.title') })).toBeNull();
  });

  // Ruling Q1 (2026-12-21; US3 scenario 4): the record keeps the other category of a tie.
  const tieRename: Data['upgradeRenames'][number] = {
    ...grammarRename,
    oldSlug: 'akcesoria',
    newSlug: 'ogrod-akcesoria',
    reason: 'duplicate',
    tie: true,
    legacyRedirect: false,
    legacyRedirectPaths: [],
    tieWith: { categoryId: HOLDER, category: { name: { 'en-US': 'Garden accessories', 'pl-PL': 'Akcesoria ogrodowe' }, slug: 'akcesoria' } },
  };

  it('names the other category of a tie, and opens it in the panel', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [tieRename] }) });
    const harness = renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.tieWith', { name: 'Garden accessories' }))).toBeTruthy();
    expect(screen.queryByText(tr('categories.urlKeys.upgrade.tie'))).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: tr('categories.urlKeys.upgrade.tieOpen', { name: 'Garden accessories' }) }));
    expect(harness.opened).toEqual([HOLDER]);
  });

  it('names the other category without a link where the panel cannot open it', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [tieRename] }) });
    renderSection({ canOpen: false });
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.tieWith', { name: 'Garden accessories' }))).toBeTruthy();
    expect(screen.queryByRole('button', { name: tr('categories.urlKeys.upgrade.tieOpen', { name: 'Garden accessories' }) })).toBeNull();
  });

  it('falls back to the other category’s key when it has no name', async () => {
    getSpy.mockResolvedValue({
      data: keysFixture({ upgradeRenames: [{ ...tieRename, tieWith: { categoryId: HOLDER, category: { name: {}, slug: 'akcesoria' } } }] }),
    });
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.tieWith', { name: 'akcesoria' }))).toBeTruthy();
  });

  it('says the other category was deleted since, with no link, once it is gone', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [{ ...tieRename, tieWith: { categoryId: HOLDER, category: null } }] }) });
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.tieDeleted'))).toBeTruthy();
    expect(screen.queryByText(tr('categories.urlKeys.upgrade.tie'))).toBeNull();
    expect(screen.queryByRole('button', { name: /Garden accessories/ })).toBeNull();
  });

  it('names the other category in Polish', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [tieRename] }) });
    renderSection({ language: 'pl' });
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.tieWith', { name: 'Akcesoria ogrodowe' }, plBundle))).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('categories.urlKeys.upgrade.tieOpen', { name: 'Akcesoria ogrodowe' }, plBundle) })).toBeTruthy();
    expect(tr('categories.urlKeys.upgrade.tieDeleted', {}, plBundle)).not.toBe(tr('categories.urlKeys.upgrade.tieDeleted'));
  });

  it('lists each former spelling read-only, with where it leads on every channel and when it changed', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    const heading = await screen.findByRole('heading', { name: new RegExp(escape(tr('categories.urlKeys.former.title'))) });
    const list = heading.closest('section') as HTMLElement;
    expect(within(list).getByText('Narzedzia')).toBeTruthy();
    expect(within(list).getByText(tr('categories.urlKeys.former.leadsTo', { channel: 'b2b', path: '/c/narzedzia' }))).toBeTruthy();
    expect(within(list).getByText(tr('categories.urlKeys.former.leadsTo', { channel: 'retail', path: '/en/c/narzedzia-sklep' }))).toBeTruthy();
    expect(within(list).getByText(/2026/)).toBeTruthy();
    // Read-only: nothing to type into.
    expect(within(list).queryByRole('textbox')).toBeNull();
  });

  it('disables a former spelling after a confirmation, then reads the keys again', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    const disable = await screen.findByRole('button', { name: tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' }) });
    await userEvent.click(disable);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(tr('categories.urlKeys.former.disableBody', { old: 'Narzedzia' }))).toBeTruthy();
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [{ ...grammarRename, legacyRedirect: false, legacyRedirectPaths: [] }] }) });
    await userEvent.click(within(dialog).getByRole('button', { name: tr('categories.urlKeys.former.disableConfirm') }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(`/api/v1/admin/catalog/categories/${CATEGORY}/former-spellings/${RENAME}/disable`, {}),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' }) })).toBeNull());
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('cancelling the confirmation disables nothing', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' }) }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getAllByRole('button').find((b) => b.textContent !== tr('categories.urlKeys.former.disableConfirm'))!);
    expect(postSpy).not.toHaveBeenCalled();
  });
});

describe('CategoryUrlKeysSection — undoing a disabled former spelling (FR-030, quickstart 1.3)', () => {
  const offRename: Data['upgradeRenames'][number] = {
    ...grammarRename,
    legacyRedirect: false,
    legacyRedirectPaths: [],
    legacyRedirectDisabledAt: '2026-12-20T09:00:00.000Z',
    legacyRedirectUndoable: true,
  };
  const UNDO_URL = `/api/v1/admin/catalog/categories/${CATEGORY}/former-spellings/${RENAME}/disable/undo`;
  const undoName = tr('categories.urlKeys.former.undoFor', { old: 'Narzedzia' });
  const disableName = tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' });

  it('lists a disabled spelling that can be undone as off, with an Undo and no Disable', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection();
    const heading = await screen.findByRole('heading', { name: new RegExp(escape(tr('categories.urlKeys.former.title'))) });
    const list = heading.closest('section') as HTMLElement;
    expect(within(list).getByText('Narzedzia')).toBeTruthy();
    expect(within(list).getByText(tr('categories.urlKeys.former.off'))).toBeTruthy();
    expect(within(list).getByText(tr('categories.urlKeys.former.disabledOn', { date: formatDate('2026-12-20T09:00:00.000Z', 'en') }))).toBeTruthy();
    expect(within(list).getByRole('button', { name: undoName })).toBeTruthy();
    expect(within(list).queryByRole('button', { name: disableName })).toBeNull();
    // It leads nowhere while it is off.
    expect(within(list).queryByText(tr('categories.urlKeys.former.leadsTo', { channel: 'b2b', path: '/c/narzedzia' }))).toBeNull();
  });

  it('does not list a spelling the upgrade left without a redirect, which has nothing to undo', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [{ ...offRename, legacyRedirectDisabledAt: null, legacyRedirectUndoable: false }] }) });
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.upgrade.notice', { old: 'Narzedzia', new: 'narzedzia' }))).toBeTruthy();
    expect(screen.queryByRole('heading', { name: tr('categories.urlKeys.former.title') })).toBeNull();
    expect(screen.queryByRole('button', { name: undoName })).toBeNull();
  });

  it('undo is busy while it runs, then the row redirects again, it is announced and focus lands on the row’s Disable', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection();
    const undo = await screen.findByRole('button', { name: undoName });
    const status = screen.getByRole('status');
    let finish: (value: unknown) => void = () => undefined;
    postSpy.mockReturnValueOnce(new Promise((r) => (finish = r)));
    await userEvent.click(undo);
    // Pending: no confirmation, the control is disabled and busy, and says what it is doing.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(postSpy).toHaveBeenCalledWith(UNDO_URL, {});
    expect((undo as HTMLButtonElement).disabled).toBe(true);
    expect(undo.getAttribute('aria-busy')).toBe('true');
    expect(undo.textContent).toContain(tr('categories.urlKeys.former.undoing'));

    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    finish({ data: { undoStatus: 'reverted', reverted: 1, conflicts: [] } });
    const disable = await screen.findByRole('button', { name: disableName });
    await waitFor(() => expect(document.activeElement).toBe(disable));
    expect(screen.queryByRole('button', { name: undoName })).toBeNull();
    expect(screen.getByText(tr('categories.urlKeys.former.leadsTo', { channel: 'b2b', path: '/c/narzedzia' }))).toBeTruthy();
    expect(status.textContent).toBe(tr('categories.urlKeys.former.restored'));
    expect(status.isConnected).toBe(true);
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('a failed undo says so beside the row, announces it politely and can be tried again', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection();
    const undo = await screen.findByRole('button', { name: undoName });
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live') ?? 'polite').toBe('polite');
    postSpy.mockRejectedValueOnce(new Error('network'));
    await userEvent.click(undo);
    const message = tr('categories.urlKeys.former.error.undo');
    await waitFor(() => expect(status.textContent).toBe(message));
    const visible = screen.getAllByText(message).find((node) => node !== status);
    expect(visible).toBeTruthy();
    expect(visible!.closest('.text-destructive')).toBeTruthy();
    // The message describes the control, which is usable again; nothing was read again.
    expect(undo.getAttribute('aria-describedby')).toBe(visible!.closest('[id]')!.id);
    expect((undo as HTMLButtonElement).disabled).toBe(false);
    expect(undo.getAttribute('aria-busy')).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(1);

    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    await userEvent.click(undo);
    expect(await screen.findByRole('button', { name: disableName })).toBeTruthy();
    expect(screen.queryByText(message, { selector: '.text-destructive *' })).toBeNull();
  });

  it('a 409 says the row changed since, and reads the keys again', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection();
    const undo = await screen.findByRole('button', { name: undoName });
    postSpy.mockRejectedValueOnce(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'changed' } } as never));
    await userEvent.click(undo);
    expect(await screen.findAllByText(tr('categories.urlKeys.former.error.undoConflict'))).not.toHaveLength(0);
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
  });

  it('a 404 says there is nothing to undo any more, and reads the keys again', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection();
    const undo = await screen.findByRole('button', { name: undoName });
    postSpy.mockRejectedValueOnce(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'gone' } } as never));
    await userEvent.click(undo);
    expect(await screen.findAllByText(tr('categories.urlKeys.former.error.undoGone'))).not.toHaveLength(0);
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
  });

  it.each([
    { from: grammarRename, to: offRename, click: disableName, focused: undoName },
    { from: offRename, to: grammarRename, click: undoName, focused: disableName },
  ])('focus lands on the row’s other control when the list is drawn again late (#3498): $click', async ({ from, to, click, focused }) => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [from] }) });
    postSpy.mockResolvedValue({ data: { undoStatus: 'reverted', reverted: 1, conflicts: [] } });
    renderSection();
    const pressed = await screen.findByRole('button', { name: click });
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [to] }) });
    const timers = timersBeforeTheRedraw();
    try {
      await userEvent.click(pressed);
      const dialog = screen.queryByRole('dialog');
      if (dialog) await userEvent.click(within(dialog).getByRole('button', { name: tr('categories.urlKeys.former.disableConfirm') }));
      const control = await screen.findByRole('button', { name: focused });
      await waitFor(() => expect(document.activeElement).toBe(control));
    } finally {
      timers.mockRestore();
    }
  });

  it('after a disable the row stays, now off, and focus lands on its Undo', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: disableName }));
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: tr('categories.urlKeys.former.disableConfirm') }));
    const undo = await screen.findByRole('button', { name: undoName });
    await waitFor(() => expect(document.activeElement).toBe(undo));
  });

  it('without catalog:write the disabled spelling is shown with no Undo', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection({ canWrite: false });
    expect(await screen.findByText(tr('categories.urlKeys.former.off'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: undoName })).toBeNull();
  });

  it('is axe-clean with a disabled spelling and a failed undo, and its labels are in Polish', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [offRename] }) });
    renderSection({ language: 'pl' });
    const undo = await screen.findByRole('button', { name: tr('categories.urlKeys.former.undoFor', { old: 'Narzedzia' }, plBundle) });
    expect(screen.getByText(tr('categories.urlKeys.former.off', {}, plBundle))).toBeTruthy();
    postSpy.mockRejectedValueOnce(new Error('network'));
    await userEvent.click(undo);
    await screen.findAllByText(tr('categories.urlKeys.former.error.undo', {}, plBundle));
    const result = await axe.run(document.body, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    for (const key of ['off', 'disabledOn', 'undo', 'undoFor', 'undoing', 'restored', 'error.undo', 'error.undoConflict', 'error.undoGone']) {
      expect(tr(`categories.urlKeys.former.${key}`, {}, plBundle), key).not.toBe(tr(`categories.urlKeys.former.${key}`));
    }
  });
});

describe('CategoryUrlKeysSection — read-only without catalog:write (US4 scenario 5, FR-022)', () => {
  it('shows the keys and addresses with nothing to change', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection({ canWrite: false });
    await openSection();
    const retail = screen.getByRole('group', { name: 'retail' });
    expect(within(retail).queryAllByRole('checkbox')).toHaveLength(0);
    for (const input of within(retail).getAllByRole('textbox')) expect((input as HTMLInputElement).readOnly).toBe(true);
    expect(within(retail).getByText(tr('categories.urlKeys.address', { path: '/c/wiertarki' }))).toBeTruthy();
    expect(within(retail).queryByRole('button', { name: tr('categories.urlKeys.orphan.removeFor', { key: 'bohrer' }) })).toBeNull();
    expect(screen.queryByRole('button', { name: tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' }) })).toBeNull();
  });
});

describe('CategoryUrlKeysSection — after a write (T042)', () => {
  it('a new reloadKey reads the keys again and keeps the section on screen meanwhile', async () => {
    const view = (reloadKey: number): ReactNode => (
      <TranslationProvider language="en" initialBundle={{ catalog: enBundle }}>
        <CategoryUrlKeysSection categoryId={CATEGORY} globalKey="narzedzia" canWrite staged={{}} onStage={(): void => undefined} errors={{}} reloadKey={reloadKey} />
      </TranslationProvider>
    );
    const { rerender } = render(view(0));
    await openSection();
    let resolve: (value: unknown) => void = () => undefined;
    getSpy.mockReturnValue(new Promise((r) => (resolve = r)));
    rerender(view(1));
    // Still on screen, marked busy, while the second read is on its way.
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
    expect(screen.getAllByLabelText(tr('categories.urlKeys.channelKey'))).toHaveLength(2);
    expect(screen.queryByText(tr('categories.urlKeys.loading'))).toBeNull();
    resolve({
      data: keysFixture({
        effective: keysFixture().effective.map((e) => (e.channelId === B2B ? { ...e, key: 'sklep-b2b', source: 'channel' as const, path: '/c/sklep-b2b' } : e)),
      }),
    });
    expect(await screen.findByText(tr('categories.urlKeys.address', { path: '/c/sklep-b2b' }))).toBeTruthy();
  });

  it('announces a disabled redirect in a region that stays mounted', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: tr('categories.urlKeys.former.disableFor', { old: 'Narzedzia' }) }));
    const status = screen.getByRole('status');
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [{ ...grammarRename, legacyRedirect: false, legacyRedirectPaths: [] }] }) });
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: tr('categories.urlKeys.former.disableConfirm') }));
    await waitFor(() => expect(status.textContent).toBe(tr('categories.urlKeys.former.disabled')));
    expect(status.isConnected).toBe(true);
  });

  it('a typed key is made into a key when the field is left', async () => {
    const harness = renderSection();
    await openSection();
    const retail = screen.getByRole('group', { name: 'retail' });
    const channel = within(retail).getByLabelText(tr('categories.urlKeys.channelKey'));
    await userEvent.clear(channel);
    await userEvent.type(channel, 'Wiertarki Ogród_2');
    await userEvent.tab();
    expect(harness.stages.at(-1)).toEqual([urlKeyScopeId(RETAIL, null), { op: 'set', value: 'wiertarki-ogrod-2' }]);
  });
});

describe('CategoryUrlKeysSection — loading and failure', () => {
  it('says it is loading, then shows the section', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    getSpy.mockReturnValue(new Promise((r) => (resolve = r)));
    renderSection();
    expect(screen.getByText(tr('categories.urlKeys.loading'))).toBeTruthy();
    resolve({ data: keysFixture() });
    expect(await screen.findByRole('button', { name: new RegExp(escape(tr('categories.urlKeys.title'))) })).toBeTruthy();
  });

  it('a failed read says so and offers a retry that reads again', async () => {
    getSpy.mockRejectedValueOnce(new Error('down'));
    renderSection();
    expect(await screen.findByText(tr('categories.urlKeys.error.load'))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: tr('categories.urlKeys.retry') }));
    expect(await screen.findByRole('button', { name: new RegExp(escape(tr('categories.urlKeys.title'))) })).toBeTruthy();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});

describe('CategoryUrlKeysSection — accessibility and Polish (US4 scenario 6, FR-023)', () => {
  it('is axe-clean opened, with the upgrade notice, a named tie and the former spellings', async () => {
    getSpy.mockResolvedValue({
      data: keysFixture({
        upgradeRenames: [
          grammarRename,
          {
            ...grammarRename,
            id: '44444444-4444-4444-8444-444444444402',
            oldSlug: 'akcesoria',
            newSlug: 'ogrod-akcesoria',
            reason: 'duplicate',
            tie: true,
            legacyRedirect: false,
            legacyRedirectPaths: [],
            tieWith: { categoryId: HOLDER, category: { name: { 'en-US': 'Garden accessories' }, slug: 'akcesoria' } },
          },
        ],
      }),
    });
    const { container } = { container: document.body };
    renderSection();
    await openSection();
    const result = await axe.run(container, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });

  it('every label of the section is in Polish', async () => {
    getSpy.mockResolvedValue({ data: keysFixture({ upgradeRenames: [grammarRename] }) });
    renderSection({ language: 'pl' });
    await openSection('pl');
    expect(screen.getByRole('heading', { name: new RegExp(escape(tr('categories.urlKeys.former.title', {}, plBundle))) })).toBeTruthy();
    expect(tr('categories.urlKeys.former.title', {}, plBundle)).toBe('Dawne zapisy adresu (aktualizacja)');
    expect(screen.getAllByLabelText(tr('categories.urlKeys.channelKey', {}, plBundle))).toHaveLength(2);
    expect(screen.getByText(tr('categories.urlKeys.orphan.badge', {}, plBundle))).toBeTruthy();
    // Every key the section names exists in both bundles.
    const keys = Object.keys(enBundle).filter((key) => key.startsWith('categories.urlKeys.'));
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((key) => plBundle[key] === undefined)).toEqual([]);
  });
});
