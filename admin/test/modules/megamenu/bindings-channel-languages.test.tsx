import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import type { MegamenuDetail, SalesChannelDetail } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { megamenuClient } from '../../../../packages/modules/megamenu/src/admin/api/megamenu-client';
import { MegamenuEditor } from '../../../../packages/modules/megamenu/src/admin/pages/MegamenuEditor';

/**
 * Picking a sales channel in the add-binding row offers that channel's languages. The panel read
 * them from `res.data.languages`, but `GET /api/v1/admin/sales-channels/:code` replies with the
 * bare `SalesChannelDetail` — so every pick failed with "Cannot read properties of undefined
 * (reading 'languages')", the language picker stayed empty and no binding could be added.
 */
function bundleOf(pkg: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(__dirname, `../../../../packages/modules/${pkg}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const en = bundleOf('megamenu');
const core = bundleOf('_i18n');

const menu = {
  id: 'menu-1',
  name: 'Main menu',
  description: null,
  version: 1,
  bindings: [],
  items: [],
} as unknown as MegamenuDetail;

const detail = {
  id: 'channel-1',
  code: 'pl_retail',
  languages: ['pl-PL', 'en-US'],
} as unknown as SalesChannelDetail;

beforeEach(() => {
  vi.spyOn(megamenuClient, 'getMenu').mockResolvedValue(menu);
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels?')) {
      return Promise.resolve({ items: [{ id: 'channel-1', code: 'pl_retail' }] } as never);
    }
    // The server's reply shape: the detail itself, no `data` envelope.
    if (path === '/api/v1/admin/sales-channels/pl_retail') return Promise.resolve(detail as never);
    return Promise.resolve({ items: [], data: [] } as never);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MegamenuEditor — the add-binding row offers the picked channel’s languages', () => {
  it('lists the languages of the channel detail and shows no error', async () => {
    renderWithI18n(
      <MemoryRouter initialEntries={['/megamenu/menu-1']}>
        <Routes>
          <Route path="/megamenu/:id" element={<MegamenuEditor />} />
        </Routes>
      </MemoryRouter>,
      { megamenu: en, core },
    );
    await screen.findByRole('heading', { level: 1, name: 'Main menu' });

    const channelPicker = screen.getByLabelText(en['bindings.salesChannelLabel']!);
    await within(channelPicker).findByRole('option', { name: 'pl_retail' });
    fireEvent.change(channelPicker, { target: { value: 'channel-1' } });

    const languagePicker = screen.getByLabelText(en['bindings.languageLabel']!);
    await waitFor(() =>
      expect(within(languagePicker).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual([
        '',
        'pl-PL',
        'en-US',
      ]),
    );
    expect(screen.queryByText(/reading 'languages'/)).toBeNull();
  });
});
