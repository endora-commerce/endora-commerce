import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import type { MegamenuDetail, MegamenuItem, MegamenuSummary } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { megamenuClient } from '../../../../packages/modules/megamenu/src/admin/api/megamenu-client';
import { missingLabels } from '../../../../packages/modules/megamenu/src/admin/lib/missing-labels';
import { MegamenuEditor } from '../../../../packages/modules/megamenu/src/admin/pages/MegamenuEditor';

/** Issue #3861 — what the storefront shows is not replaced or taken off unasked, and an item it cannot name is pointed out. */
const bundle = (pkg: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(__dirname, `../../../../packages/modules/${pkg}/i18n/en.json`), 'utf8'));
const en = bundle('megamenu');
const copy = (key: string, params: Record<string, string> = {}): string =>
  Object.entries(params).reduce((text, [k, v]) => text.replace(`{${k}}`, v), en[key]!);

const item = (id: string, labels: Record<string, string>, kind = 'external-link'): MegamenuItem =>
  ({ id, parentId: null, position: 0, kind, labels, target: { url: 'https://example.com' }, presentation: 'link', alignment: 'start' }) as unknown as MegamenuItem;

const menu = (over: Partial<MegamenuDetail> = {}): MegamenuDetail =>
  ({
    id: 'menu-1',
    name: 'Winter menu',
    description: null,
    version: 3,
    bindings: [{ salesChannelId: 'channel-1', language: 'pl-PL', active: false }],
    items: [item('a', { 'pl-PL': 'Sklep' })],
    ...over,
  }) as unknown as MegamenuDetail;

const live = (language: string): MegamenuSummary =>
  ({ id: 'menu-2', name: 'Old menu', bindings: [{ salesChannelId: 'channel-1', language, active: true }] }) as unknown as MegamenuSummary;

async function open(stored: MegamenuDetail, others: MegamenuSummary[] = []): Promise<void> {
  vi.spyOn(megamenuClient, 'getMenu').mockResolvedValue(stored);
  vi.spyOn(megamenuClient, 'listMenus').mockResolvedValue({ data: [stored, ...others], nextCursor: null });
  renderWithI18n(
    <MemoryRouter initialEntries={['/megamenu/menu-1']}>
      <Routes>
        <Route path="/megamenu/:id" element={<MegamenuEditor />} />
      </Routes>
    </MemoryRouter>,
    { megamenu: en, core: bundle('_i18n') },
  );
  await screen.findByRole('heading', { level: 1, name: 'Winter menu' });
  if (stored.bindings.length > 0) await screen.findByText('web', { selector: 'td' });
}

beforeEach(() => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [{ id: 'channel-1', code: 'web' }] } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('activating a megamenu', () => {
  it('asks first when another one is live in that place, and names it', async () => {
    const activate = vi.spyOn(megamenuClient, 'activate').mockResolvedValue({ previouslyActive: { name: 'Old menu' } } as never);
    await open(menu(), [live('pl-PL')]);

    fireEvent.click(screen.getByRole('button', { name: copy('bindings.activate') }));
    const dialog = await screen.findByRole('dialog', { name: copy('bindings.activateConfirm.title') });
    expect(dialog.textContent).toContain(copy('bindings.activateConfirm.message', { name: 'Old menu', channel: 'web', language: 'pl-PL' }));
    fireEvent.click(within(dialog).getByRole('button', { name: copy('common.cancel') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(activate).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: copy('bindings.activate') }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy('bindings.activate') }));
    await waitFor(() => expect(activate).toHaveBeenCalledWith('menu-1', { salesChannelId: 'channel-1', language: 'pl-PL' }));
  });

  it('does not ask when the one live is in another language', async () => {
    const activate = vi.spyOn(megamenuClient, 'activate').mockResolvedValue({ previouslyActive: null } as never);
    await open(menu(), [live('en-US')]);
    fireEvent.click(screen.getByRole('button', { name: copy('bindings.activate') }));
    await waitFor(() => expect(activate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('activates nothing when it cannot tell what is live', async () => {
    const activate = vi.spyOn(megamenuClient, 'activate');
    await open(menu());
    vi.mocked(megamenuClient.listMenus).mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: copy('bindings.activate') }));
    await screen.findByText('offline');
    expect(activate).not.toHaveBeenCalled();
  });

  it('says in the question which items have no label in the language', async () => {
    await open(menu({ items: [item('a', { 'en-US': 'Contact' })] }), [live('pl-PL')]);
    fireEvent.click(screen.getByRole('button', { name: copy('bindings.activate') }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(copy('missingLabels.warning', { language: 'pl-PL', items: 'Contact' }));
  });
});

it('asks before deactivating, and says the shop has no menu there afterwards', async () => {
  const deactivate = vi.spyOn(megamenuClient, 'deactivate').mockResolvedValue(undefined);
  await open(menu({ bindings: [{ salesChannelId: 'channel-1', language: 'pl-PL', active: true }] as never }));

  fireEvent.click(screen.getByRole('button', { name: copy('bindings.deactivate') }));
  const dialog = await screen.findByRole('dialog', { name: copy('bindings.deactivateConfirm.title') });
  expect(dialog.textContent).toContain(copy('bindings.deactivateConfirm.message', { channel: 'web', language: 'pl-PL' }));
  expect(deactivate).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: copy('bindings.deactivate') }));
  await waitFor(() => expect(deactivate).toHaveBeenCalledTimes(1));
});

describe('an item without a label in a language of the bindings', () => {
  it('is named in the editor and counted at the binding, and the warning goes once it is labelled', async () => {
    await open(menu({ items: [item('a', { 'en-US': 'Contact' })] }));
    const warning = copy('missingLabels.warning', { language: 'pl-PL', items: 'Contact' });
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByText(copy('missingLabels.count', { count: '1' }))).toBeTruthy();

    fireEvent.click(screen.getByText('Contact').closest('button')!);
    fireEvent.change(screen.getByPlaceholderText(copy('itemConfig.labelPlaceholder', { language: 'pl-PL' })), { target: { value: 'Kontakt' } });
    expect(screen.queryByText(warning)).toBeNull();
  });

  it('is not reported when a category or a page lends its name, or when it shows no text', () => {
    const items = ['category-link', 'cms-page-link', 'category-tree', 'asset', 'cms-block-embed'].map((kind) => item(kind, {}, kind));
    expect(missingLabels(items, ['pl-PL'], '-')).toEqual([]);
    expect(missingLabels([item('g', { 'pl-PL': ' ' }, 'group')], ['pl-PL', 'en-US'], '-')).toEqual([
      { language: 'pl-PL', items: ['-'] },
      { language: 'en-US', items: ['-'] },
    ]);
  });
});

it('names the language a label is stored in before the first binding, and lets it be edited', async () => {
  await open(menu({ bindings: [], items: [] }));
  fireEvent.click(screen.getByRole('button', { name: copy('tree.addTopLevel') }));
  expect(screen.getByText(copy('itemConfig.labelStoredIn', { language: 'en-US' }))).toBeTruthy();
  expect(screen.getByDisplayValue(copy('editor.newItemLabel'))).toBeTruthy();
});
