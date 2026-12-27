import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { ApiError, INERT_SAVE_SESSION } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3268 — a product whose URL key another product has on a sales channel is refused there. The
 * screen lets the operator set the product's own key on that channel and repeats the write: adding
 * it on the product's Channels tab, or deleting a channel whose products move to the default one.
 */

const api = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: (...args: unknown[]) => api.get(...args),
    put: (...args: unknown[]) => api.put(...args),
    delete: (...args: unknown[]) => api.delete(...args),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

const salesChannels = await import('@endora-commerce/mod-sales-channels/admin');
const { SalesChannelEditPage } = await import('../../../../packages/modules/sales_channels/src/admin/pages/SalesChannelEditPage');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = {
  sales_channels: read('../packages/modules/sales_channels/i18n/en.json'),
  core: read('../packages/modules/_i18n/i18n/en.json'),
};

const PRODUCT = '11111111-1111-4111-8111-111111111101';
const EU = '61111111-2222-4333-8444-555555555555';
const PERMISSIONS = ['sales_channels:read', 'sales_channels:write', 'catalog:read', 'catalog:write'];
const KEYS_URL = `/api/v1/admin/catalog/products/${PRODUCT}/url-keys`;

const refusal = (overrides: { code?: string; conflicts?: object[] } = {}) => ({
  code: overrides.code ?? 'joins_channel',
  key: 'bolt',
  language: 'pl-PL, en-US',
  channel: 'eu',
  product: 'Bolt M8',
  conflicts: overrides.conflicts ?? [{ channelId: EU, languageCode: null, key: 'bolt', kind: 'current', claimLanguageCode: null }],
});
const taken = (details = refusal()) =>
  new ApiError(409, { error: { code: 'URL_KEY_TAKEN', message: 'Its URL key bolt is already used there by Bolt M8.', details } } as never);

describe('adding a product to a channel where its URL key is taken', () => {
  beforeEach(() => {
    for (const spy of Object.values(api)) spy.mockReset();
    api.get.mockImplementation(async (url: string) =>
      url.includes('/by-entity/')
        ? { entityType: 'product', entityId: PRODUCT, channels: [] }
        : { items: [{ id: EU, code: 'eu', name: { 'en-US': 'EU' }, active: true, systemDefault: false }], page: 1, pageSize: 20, total: 1 },
    );
  });

  async function refuse(details = refusal()): Promise<void> {
    api.put.mockRejectedValueOnce(taken(details));
    renderWithI18n(
      withSession(
        <MemoryRouter>
          <AdminZone name="product.editor.channels" props={{ productId: PRODUCT, saveSession: INERT_SAVE_SESSION }} />
        </MemoryRouter>,
        {
          session: adminSession({ permissions: PERMISSIONS }),
          presence: modulePresence({ present: ['sales_channels'] }),
          contributions: [{ moduleId: 'sales_channels', contributions: salesChannels.contributions }],
        },
      ),
      bundle,
    );
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'eu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText('Its URL key bolt is already used there by Bolt M8.');
  }

  it('asks for a key there, says the product is not on the channel yet, then sets the key and adds it', async () => {
    await refuse();
    expect(screen.getByText(/The product is not on eu yet/)).toBeInTheDocument();
    const field = screen.getByLabelText(/URL key on eu/, { selector: 'input' });
    await waitFor(() => expect(field).toHaveFocus());
    api.put.mockResolvedValue({});
    fireEvent.change(field, { target: { value: 'Bolt-EU' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set key and add' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Set key and add' })).toBeNull());
    expect(api.put.mock.calls.slice(1)).toEqual([
      [KEYS_URL, { channelKeys: [{ channelId: EU, languageCode: null, key: 'bolt-eu' }] }],
      [`/api/v1/admin/sales-channels/eu/product/${PRODUCT}`, {}],
    ]);
  });

  it('refuses a key of the wrong form at its field, before any request', async () => {
    await refuse();
    fireEvent.change(screen.getByLabelText(/URL key on eu/, { selector: 'input' }), { target: { value: 'bolt eu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set key and add' }));
    expect(screen.getByLabelText(/URL key on eu/, { selector: 'input' })).toHaveAttribute('aria-invalid', 'true');
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('keeps the form and shows why when the new key is taken too', async () => {
    await refuse();
    api.put.mockRejectedValueOnce(new ApiError(409, { error: { code: 'URL_KEY_TAKEN', message: 'Also taken.' } } as never));
    fireEvent.change(screen.getByLabelText(/URL key on eu/, { selector: 'input' }), { target: { value: 'nut' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set key and add' }));
    expect(await screen.findByText('Also taken.')).toBeInTheDocument();
    expect(api.put).toHaveBeenCalledTimes(2);
  });

  it('offers to take over a former address, one field per language', async () => {
    const at = (languageCode: string) => ({ channelId: EU, languageCode, key: `bolt-${languageCode.slice(0, 2)}`, kind: 'redirect', claimLanguageCode: languageCode });
    await refuse(refusal({ code: 'joins_channel_former', conflicts: [at('pl-PL'), at('en-US')] }));
    expect(screen.getAllByLabelText(/URL key on eu, /, { selector: 'input' })).toHaveLength(2);
    api.put.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Take over the former address' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(3));
    expect(api.put.mock.calls[1]).toEqual([
      KEYS_URL,
      {
        channelKeys: [
          { channelId: EU, languageCode: 'pl-PL', key: 'bolt-pl' },
          { channelId: EU, languageCode: 'en-US', key: 'bolt-en' },
        ],
        confirmTakeover: ['bolt-pl', 'bolt-en'],
      },
    ]);
  });
});

describe('deleting a channel whose products the default channel cannot take', () => {
  const CHANNEL = {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'retail',
    name: { 'en-US': 'Retail' },
    active: true,
    systemDefault: false,
    defaultLanguage: 'en-US',
    languages: ['en-US'],
    defaultCurrency: 'PLN',
    currencies: ['PLN'],
    version: 1,
  };

  it('names each one with a field for a key there, then deletes', async () => {
    for (const spy of Object.values(api)) spy.mockReset();
    api.get.mockImplementation(async (url: string) => (url.endsWith('/sales-channels/retail') ? CHANNEL : { items: [], data: [] }));
    const zero = (details?: object) =>
      new ApiError(422, { error: { code: 'ENTITY_WOULD_HAVE_ZERO_CHANNELS', message: details ? 'Not deleted yet.' : 'Would be orphaned.', details } } as never);
    api.delete
      .mockRejectedValueOnce(zero())
      .mockRejectedValueOnce(
        zero({
          code: 'default_channel_refuses',
          hasMore: true,
          refusals: [{ entityId: PRODUCT, entityName: 'Bolt M6', code: 'URL_KEY_TAKEN', message: 'taken', details: refusal({ code: 'moves_to_default' }) }],
        }),
      )
      .mockResolvedValue(undefined);
    renderWithI18n(
      withSession(
      <MemoryRouter initialEntries={['/sales-channels/retail']}>
        <Routes>
          <Route path="/sales-channels/:code" element={<SalesChannelEditPage />} />
          <Route path="/sales-channels" element={<p>the list</p>} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: PERMISSIONS }), presence: modulePresence({ present: ['sales_channels'] }), contributions: [] },
      ),
      bundle,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move and delete' }));

    const heading = await screen.findByRole('heading', { name: 'The channel was not deleted' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('Its URL key bolt (pl-PL, en-US) is already used on eu by Bolt M8.')).toBeInTheDocument();
    expect(screen.getByText(/There are more records like these/)).toBeInTheDocument();
    api.put.mockResolvedValue({});
    fireEvent.change(screen.getByLabelText(/URL key on eu/, { selector: 'input' }), { target: { value: 'bolt-m6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set key' }));
    expect(await screen.findByText('Bolt M6: the URL key is set.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move and delete the channel' }));
    expect(await screen.findByText('the list')).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledTimes(3);
  });
});
