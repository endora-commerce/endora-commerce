import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';

/**
 * Feature 214, US4 (T041; `specs/214-category-url-keys/contracts/admin-api.md` §2, §3) — the
 * category editor relabels its slug "URL key" (the Global key) and mounts the URL-key section.
 * Key edits are part of the editor's one Save: they count in its unsaved changes and travel as
 * `channelUrlKeys` in the same `PATCH`. A taken key is shown under its cell, naming the holder.
 * Without `catalog:write` the URL key and the section are read-only (FR-022). The create form keeps
 * the Global key only (architect ruling, 2026-12-20): per-channel keys are edited once the category
 * exists.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { CategoriesTree } = await import('../../../../packages/modules/catalog/src/admin/pages/CategoriesTree');
const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
  '@endora-commerce/admin-kit/lib',
);

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/catalog/i18n/en.json');
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const bundle = { catalog: en, core: coreEn };

function tr(key: string, values: Record<string, string> = {}): string {
  const raw = en[key];
  if (raw === undefined) throw new Error(`missing catalog key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => values[name] ?? `{${name}}`);
}

const FURNITURE = '33333333-3333-4333-8333-333333333301';
const LIGHTING = '33333333-3333-4333-8333-333333333302';
const RETAIL = '11111111-1111-4111-8111-111111111101';
const CATEGORIES_URL = '/api/v1/admin/catalog/categories';

const urlKeys = {
  globalKey: 'furniture',
  channelKeys: [],
  effective: [
    { channelId: RETAIL, channelCode: 'retail', languageCode: 'en-US', key: 'furniture', source: 'global', path: '/c/furniture' },
  ],
  upgradeRenames: [],
};

function renderTree(permissions: readonly string[] = ['catalog:read', 'catalog:write']): void {
  renderWithSession(
    <MemoryRouter initialEntries={['/catalog/categories']}>
      <CategoriesTree />
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      contributions: [],
      bundle,
    },
  );
}

async function openEdit(): Promise<HTMLFormElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Furniture' }));
  const field = await screen.findByLabelText('URL key');
  return field.closest('form') as HTMLFormElement;
}

async function openSection(form: HTMLElement): Promise<void> {
  const toggle = await within(form).findByRole('button', { name: new RegExp(tr('categories.urlKeys.title')) });
  // The section opens once its keys are read.
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(toggle);
}

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === CATEGORIES_URL) {
      return {
        data: [
          { id: FURNITURE, parentCategoryId: null, name: { 'en-US': 'Furniture' }, slug: 'furniture', sortOrder: 0, isActive: true },
          { id: LIGHTING, parentCategoryId: null, name: { 'en-US': 'Lighting' }, slug: 'lighting', sortOrder: 1, isActive: true },
        ],
      };
    }
    if (url === `${CATEGORIES_URL}/${FURNITURE}/url-keys`) return { data: urlKeys };
    throw new Error(`unexpected request: ${url}`);
  });
  postSpy.mockReset().mockResolvedValue({ data: { id: '00000000-0000-4000-8000-00000000c001' } });
  patchSpy.mockReset().mockResolvedValue({ data: {} });
});
afterEach(() => cleanup());

describe('CategoriesTree — URL keys in the edit panel (feature 214, US4)', () => {
  it('calls the slug "URL key" in the panel and in the tree, and mounts the section', async () => {
    renderTree();
    expect(await screen.findByRole('columnheader', { name: 'URL key' })).toBeInTheDocument();
    const form = await openEdit();
    expect((within(form).getByLabelText('URL key') as HTMLInputElement).value).toBe('furniture');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${CATEGORIES_URL}/${FURNITURE}/url-keys`));
    expect(await within(form).findByRole('button', { name: new RegExp(tr('categories.urlKeys.title')) })).toBeInTheDocument();
  });

  it('a key edit counts in the Save and travels as channelUrlKeys in the one PATCH', async () => {
    renderTree();
    const form = await openEdit();
    await openSection(form);
    const retail = within(form).getByRole('group', { name: 'retail' });
    const channel = within(retail).getByLabelText(tr('categories.urlKeys.channelKey')) as HTMLInputElement;
    // Inherited: untick "use the key above", then type an own key.
    fireEvent.click(within(retail).getAllByRole('checkbox')[0]!);
    fireEvent.change(channel, { target: { value: 'Meble' } });
    const save = within(form).getByRole('button', { name: /^Save/ });
    expect(save).toHaveTextContent('Save 1 change');
    fireEvent.click(save);
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy.mock.calls[0]![0]).toBe(`${CATEGORIES_URL}/${FURNITURE}`);
    expect(patchSpy.mock.calls[0]![1]).toMatchObject({
      slug: 'furniture',
      channelUrlKeys: [{ channelId: RETAIL, languageCode: null, key: 'meble' }],
    });
  });

  it('a key another category holds is shown under its cell, naming the holder, and the panel stays open', async () => {
    patchSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'CATEGORY_URL_KEY_TAKEN',
          message: 'This URL key is already used by another category in this sales channel.',
          requestId: 'r',
          details: {
            conflicts: [{ channelId: RETAIL, languageCode: null, key: 'lighting', heldByCategoryId: LIGHTING, heldByCategoryName: 'Lighting' }],
          },
        },
      } as never),
    );
    renderTree();
    const form = await openEdit();
    await openSection(form);
    const retail = within(form).getByRole('group', { name: 'retail' });
    fireEvent.click(within(retail).getAllByRole('checkbox')[0]!);
    fireEvent.change(within(retail).getByLabelText(tr('categories.urlKeys.channelKey')), { target: { value: 'lighting' } });
    fireEvent.click(within(form).getByRole('button', { name: /^Save/ }));
    const message = tr('categories.urlKeys.error.taken', { holder: 'Lighting', key: 'lighting' });
    expect(await within(form).findByText(message)).toBeInTheDocument();
    expect(within(retail).getByLabelText(tr('categories.urlKeys.channelKey'))).toHaveAttribute('aria-invalid', 'true');
    // Still staged: the Save still counts the edit.
    expect(within(form).getByRole('button', { name: /^Save/ })).toHaveTextContent('Save 1 change');
  });

  it('a Global key another category holds is shown under the URL key field', async () => {
    patchSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'CATEGORY_SLUG_TAKEN',
          message: 'The URL key lighting is already used by another category.',
          requestId: 'r',
          details: {
            slug: 'lighting',
            conflicts: [{ channelId: null, languageCode: null, key: 'lighting', heldByCategoryId: LIGHTING, heldByCategoryName: 'Lighting' }],
          },
        },
      } as never),
    );
    renderTree();
    const form = await openEdit();
    const field = within(form).getByLabelText('URL key');
    fireEvent.change(field, { target: { value: 'lighting' } });
    fireEvent.click(within(form).getByRole('button', { name: /^Save/ }));
    expect(await within(form).findByText(tr('categories.urlKeys.error.taken', { holder: 'Lighting', key: 'lighting' }))).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  it('a save refused while a categories file imports says so, marks no cell, and keeps the edit staged', async () => {
    // The backend answers in the request's language from the module's bundle (errors.<CODE>).
    const sentence = tr('errors.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS');
    patchSpy.mockRejectedValue(
      new ApiError(409, { error: { code: 'CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS', message: sentence, requestId: 'r' } } as never),
    );
    renderTree();
    const form = await openEdit();
    await openSection(form);
    const retail = within(form).getByRole('group', { name: 'retail' });
    fireEvent.click(within(retail).getAllByRole('checkbox')[0]!);
    fireEvent.change(within(retail).getByLabelText(tr('categories.urlKeys.channelKey')), { target: { value: 'meble' } });
    fireEvent.click(within(form).getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(within(retail).getByLabelText(tr('categories.urlKeys.channelKey'))).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByLabelText('URL key')).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByRole('button', { name: /^Save/ })).toHaveTextContent('Save 1 change');
  });

  it('without catalog:write the URL key and the section are read-only', async () => {
    renderTree(['catalog:read']);
    const form = await openEdit();
    expect(within(form).getByLabelText('URL key')).toHaveAttribute('readonly');
    await openSection(form);
    const retail = within(form).getByRole('group', { name: 'retail' });
    expect(within(retail).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(retail).getByLabelText(tr('categories.urlKeys.channelKey'))).toHaveAttribute('readonly');
  });

  // Ruling Q1 (2026-12-21; US3 scenario 4): the tie warning names the other category and opens it.
  it('a tie warning names the other category, and its link opens that category in the panel', async () => {
    const tie = {
      id: '44444444-4444-4444-8444-444444444401',
      oldSlug: 'lighting',
      newSlug: 'furniture',
      renamedAt: '2026-12-01T10:00:00.000Z',
      reason: 'duplicate',
      tie: true,
      legacyRedirect: false,
      legacyRedirectPaths: [],
      tieWith: { categoryId: LIGHTING, category: { name: { 'en-US': 'Lighting' }, slug: 'lighting' } },
    };
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation(async (url: string) => {
      if (url === `${CATEGORIES_URL}/${FURNITURE}/url-keys`) return { data: { ...urlKeys, upgradeRenames: [tie] } };
      if (url === `${CATEGORIES_URL}/${LIGHTING}/url-keys`) return { data: { ...urlKeys, globalKey: 'lighting' } };
      return base(url);
    });
    renderTree();
    const form = await openEdit();
    expect(await within(form).findByText(tr('categories.urlKeys.upgrade.tieWith', { name: 'Lighting' }))).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: tr('categories.urlKeys.upgrade.tieOpen', { name: 'Lighting' }) }));
    await waitFor(() => expect((screen.getByLabelText('URL key') as HTMLInputElement).value).toBe('lighting'));
  });

  it('the create form names the Global key "URL key" and sends no per-channel keys', async () => {
    renderTree();
    fireEvent.click(await screen.findByRole('button', { name: en['categories.action.newRoot']! }));
    const field = await screen.findByLabelText('URL key');
    const form = field.closest('form') as HTMLFormElement;
    expect(within(form).queryByRole('button', { name: new RegExp(tr('categories.urlKeys.title')) })).toBeNull();
    fireEvent.change(field, { target: { value: 'garden' } });
    fireEvent.click(within(form).getByRole('button', { name: en['categories.action.create']! }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).not.toHaveProperty('channelUrlKeys');
    expect(postSpy.mock.calls[0]![1]).toMatchObject({ slug: 'garden' });
  });

  /**
   * Ruling OQ-4a (T067, the T040 assertions moved here by architect ruling, 2026-12-20) — a save
   * refused `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` asks before anything is written: a
   * confirmation names each address with its sales channel and whether its rule applies always or
   * only when no page is found. Cancel saves nothing; Confirm sends the same request again with
   * `confirmRedirectShadows`. Review of PR #2834: an "always" rule gives way to the category on a
   * closed channel or with a target that is not public (url_redirects' lazy tier), and the backend
   * cannot tell the second case, so the dialog states that exception wherever an "always" line is
   * listed.
   */
  describe('a key at a URL redirects rule\'s source', () => {
    const RULE_ALWAYS = '55555555-5555-4555-8555-555555555501';
    const RULE_LAZY = '55555555-5555-4555-8555-555555555502';
    const B2B_CHANNEL = '55555555-5555-4555-8555-5555555555b2';
    const shadowsRefusal = (shadows: unknown[]) =>
      new ApiError(409, {
        error: {
          code: 'CATEGORY_URL_KEY_SHADOWS_REDIRECT',
          message: tr('errors.CATEGORY_URL_KEY_SHADOWS_REDIRECT'),
          requestId: 'r',
          details: { shadows },
        },
      } as never);
    const shadows = [
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'en-US', key: 'meble', path: '/en/c/meble', ruleId: RULE_ALWAYS, applies: 'always' },
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'pl-PL', key: 'meble', path: '/pl/c/meble', ruleId: RULE_LAZY, applies: 'if_not_found' },
    ];

    async function stageChannelKey(form: HTMLElement): Promise<void> {
      await openSection(form);
      const retail = within(form).getByRole('group', { name: 'retail' });
      fireEvent.click(within(retail).getAllByRole('checkbox')[0]!);
      fireEvent.change(within(retail).getByLabelText(tr('categories.urlKeys.channelKey')), { target: { value: 'meble' } });
    }

    it('opens a confirmation naming each address and the rule\'s effect; Cancel saves nothing', async () => {
      patchSpy.mockRejectedValueOnce(shadowsRefusal(shadows));
      renderTree();
      const form = await openEdit();
      await stageChannelKey(form);
      fireEvent.click(within(form).getByRole('button', { name: /^Save/ }));
      const dialog = await screen.findByRole('dialog', { name: tr('categories.urlKeys.shadows.title') });
      expect(within(dialog).getByText(tr('categories.urlKeys.shadows.always', { channel: 'retail', path: '/en/c/meble' }))).toBeInTheDocument();
      expect(within(dialog).getByText(tr('categories.urlKeys.shadows.if_not_found', { channel: 'retail', path: '/pl/c/meble' }))).toBeInTheDocument();
      // An "always" line is listed, so the exception where the category wins is stated.
      expect(within(dialog).getByText(tr('categories.urlKeys.shadows.alwaysException'))).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: en['categories.urlKeys.shadows.cancel']! }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(patchSpy).toHaveBeenCalledTimes(1);
      // Nothing was written: the edit is still staged and the panel is open.
      expect(within(form).getByRole('button', { name: /^Save/ })).toHaveTextContent('Save 1 change');
    });

    it('Confirm sends the same request again with confirmRedirectShadows', async () => {
      patchSpy.mockRejectedValueOnce(shadowsRefusal(shadows)).mockResolvedValueOnce({ data: {} });
      renderTree();
      const form = await openEdit();
      await stageChannelKey(form);
      fireEvent.click(within(form).getByRole('button', { name: /^Save/ }));
      const dialog = await screen.findByRole('dialog', { name: tr('categories.urlKeys.shadows.title') });
      fireEvent.click(within(dialog).getByRole('button', { name: en['categories.urlKeys.shadows.confirm']! }));
      await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(2));
      const [first, second] = patchSpy.mock.calls.map((call) => call[1] as Record<string, unknown>);
      expect(first).not.toHaveProperty('confirmRedirectShadows');
      expect(second).toEqual({ ...first, confirmRedirectShadows: ['meble'] });
    });

    it('the create form asks the same way and creates once confirmed', async () => {
      postSpy
        .mockReset()
        .mockRejectedValueOnce(
          shadowsRefusal([
            { channelId: RETAIL, channelCode: 'retail', languageCode: 'en-US', key: 'garden', path: '/en/c/garden', ruleId: RULE_LAZY, applies: 'if_not_found' },
            { channelId: B2B_CHANNEL, channelCode: 'b2b', languageCode: 'en-US', key: 'garden', path: '/en/c/garden', ruleId: RULE_LAZY, applies: 'if_not_found' },
          ]),
        )
        .mockResolvedValueOnce({ data: { id: '00000000-0000-4000-8000-00000000c001' } });
      renderTree();
      fireEvent.click(await screen.findByRole('button', { name: en['categories.action.newRoot']! }));
      const field = await screen.findByLabelText('URL key');
      const form = field.closest('form') as HTMLFormElement;
      fireEvent.change(field, { target: { value: 'garden' } });
      fireEvent.click(within(form).getByRole('button', { name: en['categories.action.create']! }));
      const dialog = await screen.findByRole('dialog', { name: tr('categories.urlKeys.shadows.title') });
      // The same path on two channels is two lines, each naming its channel.
      expect(within(dialog).getByText(tr('categories.urlKeys.shadows.if_not_found', { channel: 'retail', path: '/en/c/garden' }))).toBeInTheDocument();
      expect(within(dialog).getByText(tr('categories.urlKeys.shadows.if_not_found', { channel: 'b2b', path: '/en/c/garden' }))).toBeInTheDocument();
      // No "always" line, no exception sentence.
      expect(within(dialog).queryByText(tr('categories.urlKeys.shadows.alwaysException'))).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: en['categories.urlKeys.shadows.confirm']! }));
      await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2));
      expect(postSpy.mock.calls[1]![1]).toMatchObject({ slug: 'garden', confirmRedirectShadows: ['garden'] });
    });

    it('Cancel on the create form creates nothing and keeps the form', async () => {
      postSpy.mockReset().mockRejectedValueOnce(
        shadowsRefusal([{ channelId: RETAIL, channelCode: 'retail', languageCode: 'en-US', key: 'garden', path: '/en/c/garden', ruleId: RULE_ALWAYS, applies: 'always' }]),
      );
      renderTree();
      fireEvent.click(await screen.findByRole('button', { name: en['categories.action.newRoot']! }));
      const field = await screen.findByLabelText('URL key');
      const form = field.closest('form') as HTMLFormElement;
      fireEvent.change(field, { target: { value: 'garden' } });
      fireEvent.click(within(form).getByRole('button', { name: en['categories.action.create']! }));
      const dialog = await screen.findByRole('dialog', { name: tr('categories.urlKeys.shadows.title') });
      fireEvent.click(within(dialog).getByRole('button', { name: en['categories.urlKeys.shadows.cancel']! }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect((screen.getByLabelText('URL key') as HTMLInputElement).value).toBe('garden');
    });
  });
});
