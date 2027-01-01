import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { CmsFooterPageChoice, CmsFooterPagesAdminRead, PutCmsFooterPagesRequest } from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import FooterPagesPage from '../../../../packages/modules/cms/src/admin/pages/FooterPagesPage';

/** The screen that chooses the CMS pages a sales channel's footer links to (issue #3044). */

const bundleOf = (pkg: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/en.json`), 'utf8')) as Record<string, string>;
const en = bundleOf('cms');
const core = bundleOf('_i18n');

function copy(key: string, params: Record<string, string | number> = {}): string {
  const value = en[key];
  if (!value) throw new Error(`cms/i18n/en.json carries no "${key}"`);
  return value.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const PATH = '/api/v1/admin/cms/footer-pages';
const choice = (n: number, name: string, linked = true): CmsFooterPageChoice => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, name, status: linked ? 'published' : 'draft', linked,
});
const DELIVERY = choice(1, 'Delivery');
const STORES = choice(2, 'Our stores');
const IMPRINT = choice(3, 'Imprint');

let stored: CmsFooterPagesAdminRead;
let put: ReturnType<typeof vi.spyOn>;
const lastPut = (): PutCmsFooterPagesRequest => put.mock.calls.at(-1)![1] as PutCmsFooterPagesRequest;

beforeEach(() => {
  stored = { salesChannelId: CHANNEL, support: null, legal: [], version: 0 };
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels?')) {
      const items = [[CHANNEL, 'web', 'Web store'], [OTHER, 'b2b', 'Trade store']].map(([id, code, name]) => ({
        id, code, name: { 'en-US': name }, active: true, defaultLanguage: 'en-US',
      }));
      return Promise.resolve({ items, page: 1, pageSize: 200, total: 2 } as never);
    }
    if (path === `${PATH}/${CHANNEL}`) return Promise.resolve({ data: stored } as never);
    if (path === `${PATH}/${OTHER}`) {
      return Promise.resolve({ data: { salesChannelId: OTHER, support: null, legal: [], version: 0 } } as never);
    }
    if (path.startsWith('/api/v1/admin/cms/pages?')) {
      const rows = [DELIVERY, STORES, IMPRINT].map(({ id, name }) => ({ id, name, slug: name.toLowerCase(), status: 'published', active: true }));
      return Promise.resolve({ data: rows, nextCursor: null } as never);
    }
    return Promise.reject(new Error(`unstubbed read: ${path}`));
  });
  put = vi.spyOn(apiClient, 'put').mockImplementation((_path, body) => {
    const { support, legal } = body as PutCmsFooterPagesRequest;
    const pages = (ids: string[]) => ids.map((id) => [DELIVERY, STORES, IMPRINT].find((page) => page.id === id)!);
    stored = { salesChannelId: CHANNEL, support: support && pages(support), legal: pages(legal), version: stored.version + 1 };
    return Promise.resolve({ data: stored } as never);
  });
});
afterEach(() => vi.restoreAllMocks());

async function mount(permissions: readonly string[] = ['cms.read', 'cms.write']): Promise<void> {
  renderWithI18n(
    <StrictMode>
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        {withSession(
          <MemoryRouter initialEntries={['/cms/footer']}>
            <FooterPagesPage />
          </MemoryRouter>,
          { session: adminSession({ permissions }), presence: modulePresence({ present: ['cms'] }) },
        )}
      </AppLanguageContext.Provider>
    </StrictMode>,
    { cms: en, core },
  );
  await chooseChannel(/Web store/);
  expect(screen.getByText(copy('footerPages.legal.fixed'))).toBeTruthy();
}

async function chooseChannel(name: RegExp): Promise<void> {
  fireEvent.click(screen.getByRole('combobox', { name: copy('footerPages.channel') }));
  const option = await screen.findByRole('option', { name });
  // The channel's read answers after the click. Inside `act` the lists it brings are committed and
  // their effects have run, StrictMode's second run included, before the test goes on. Outside it
  // they run in a later scheduler task, and a click that comes first is undone by that second run:
  // the page picker's cleanup drops the search the click started, and the list's focus effect
  // takes the pending Remove before the row is gone (issue #3811).
  await act(async () => {
    fireEvent.click(option);
  });
}

const mode = (name: 'default' | 'chosen'): HTMLInputElement =>
  screen.getByRole('radio', { name: copy(`footerPages.support.${name}`) }) as HTMLInputElement;
/** The rows of a group's list, by page name. */
const rows = (group: 'support' | 'legal'): string[] => {
  const list = screen.queryByRole('list', { name: copy(`footerPages.${group}`) });
  return list ? within(list).getAllByRole('listitem').map((row) => row.querySelector('span')!.firstChild!.textContent!) : [];
};
async function add(group: 'support' | 'legal', page: string): Promise<void> {
  fireEvent.click(screen.getByRole('combobox', { name: copy('footerPages.addTo', { group: copy(`footerPages.${group}`) }) }));
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(page) }, { timeout: 3000 }));
}
const save = async (): Promise<void> => {
  const calls = put.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: copy('common.save') }));
  await waitFor(() => expect(put.mock.calls.length).toBe(calls + 1));
};

describe('FooterPagesPage', () => {
  it('shows the default of a channel nobody set, and says which links always stay', async () => {
    await mount();
    expect(mode('default').checked).toBe(true);
    expect(screen.getByText(copy('footerPages.fixed'))).toBeTruthy();
    expect(screen.getAllByText(copy('footerPages.empty'))).toHaveLength(1);
  });

  it('adds pages to both groups, orders them and saves the ids', async () => {
    await mount();
    fireEvent.click(mode('chosen'));
    await add('support', 'Delivery');
    await add('support', 'Our stores');
    await add('legal', 'Imprint');
    expect(rows('support')).toEqual(['Delivery', 'Our stores']);
    expect(
      screen.getByRole('button', { name: copy('footerPages.reorder.handle', { name: 'Our stores', index: 2, total: 2 }) }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy('footerPages.moveUp', { name: 'Our stores', position: 2, total: 2 }) }));
    expect(rows('support')).toEqual(['Our stores', 'Delivery']);
    await save();
    expect(put.mock.calls[0]![0]).toBe(`${PATH}/${CHANNEL}`);
    expect(lastPut()).toEqual({ support: [STORES.id, DELIVERY.id], legal: [IMPRINT.id], expectedVersion: 0 });
    expect(await screen.findByText(copy('footerPages.saved'))).toBeTruthy();
  });

  it('does not offer a page that is already chosen in either group', async () => {
    stored = { ...stored, support: [DELIVERY], legal: [IMPRINT], version: 1 };
    await mount();
    fireEvent.click(screen.getByRole('combobox', { name: copy('footerPages.addTo', { group: copy('footerPages.legal') }) }));
    await screen.findByRole('option', { name: /Our stores/ }, { timeout: 3000 });
    expect(screen.queryByRole('option', { name: /Delivery|Imprint/ })).toBeNull();
  });

  it('saves an empty support group apart from the default, and goes back to the default', async () => {
    stored = { ...stored, support: [DELIVERY], version: 1 };
    await mount();
    const remove = screen.getByRole('button', { name: copy('footerPages.remove', { name: 'Delivery', position: 1, total: 1 }) });
    remove.focus();
    fireEvent.click(remove);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: copy('footerPages.support') }));
    await save();
    expect(lastPut()).toMatchObject({ support: [], expectedVersion: 1 });
    await waitFor(() => expect(mode('chosen').checked).toBe(true));
    fireEvent.click(mode('default'));
    await save();
    expect(lastPut()).toMatchObject({ support: null, expectedVersion: 2 });
  });

  it('adds a page once, even while the picker still offers it', async () => {
    await mount();
    await add('legal', 'Imprint');
    fireEvent.click(screen.getByRole('combobox', { name: copy('footerPages.addTo', { group: copy('footerPages.legal') }) }));
    const stale = screen.queryByRole('option', { name: /Imprint/ });
    expect(stale, 'the picker offers its last result until it has searched again').not.toBeNull();
    fireEvent.click(stale!);
    expect(rows('legal')).toEqual(['Imprint']);
  });

  it('keeps the sales channel while a save is under way', async () => {
    await mount();
    await add('legal', 'Imprint');
    let answer: (value: unknown) => void = () => {};
    put.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    await save();
    const channel = screen.getByRole('combobox', { name: copy('footerPages.channel') }) as HTMLButtonElement;
    expect(channel.disabled).toBe(true);
    answer({ data: { ...stored, legal: [IMPRINT], version: 1 } });
    await waitFor(() => expect(channel.disabled).toBe(false));
  });

  it('marks a chosen page the footer cannot link', async () => {
    stored = { ...stored, legal: [choice(3, 'Imprint', false)], version: 1 };
    await mount();
    expect(screen.getByText(copy('footerPages.notLinked'))).toBeTruthy();
    expect(screen.getByText(copy('footerPages.notLinkedHint'))).toBeTruthy();
  });

  it('loads the latest version after a conflict and says so', async () => {
    await mount();
    await add('legal', 'Imprint');
    stored = { ...stored, legal: [STORES], version: 4 };
    put.mockRejectedValueOnce(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'stale' } } as never));
    await save();
    expect(await screen.findByText(copy('footerPages.conflict'))).toBeTruthy();
    await waitFor(() => expect(rows('legal')).toEqual(['Our stores']));
  });

  it('asks before another channel drops unsaved changes', async () => {
    await mount();
    await add('legal', 'Imprint');
    await chooseChannel(/Trade store/);
    fireEvent.click(await screen.findByTestId('unsaved-changes-stay'));
    expect(rows('legal')).toEqual(['Imprint']);
    await chooseChannel(/Trade store/);
    fireEvent.click(await screen.findByTestId('unsaved-changes-discard'));
    await waitFor(() => expect(vi.mocked(apiClient.get).mock.calls.map(([path]) => path)).toContain(`${PATH}/${OTHER}`));
    await waitFor(() => expect(rows('legal')).toEqual([]));
    expect(put).not.toHaveBeenCalled();
  });

  it('is read-only without cms.write', async () => {
    stored = { ...stored, support: [DELIVERY], version: 1 };
    await mount(['cms.read']);
    expect(screen.getByText(copy('footerPages.readOnly'))).toBeTruthy();
    expect(rows('support')).toEqual(['Delivery']);
    expect(screen.queryByRole('button', { name: copy('common.save') })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove Delivery/ })).toBeNull();
    expect(mode('default').matches(':disabled')).toBe(true);
  });
});
