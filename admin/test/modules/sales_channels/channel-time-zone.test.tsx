import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { SalesChannelDetail } from '@endora-commerce/contracts';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/** Issue #2991 — the channel's time zone is set on the channel's page and saved by its one Save. */
const getSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const CHANNEL: SalesChannelDetail = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'serwis-a',
  name: { 'en-US': 'Serwis A' },
  active: true,
  anonymousAccess: true,
  prefixDefaultLanguage: true,
  systemDefault: false,
  defaultLanguage: 'pl-PL',
  defaultCurrency: 'PLN',
  themeCode: null,
  logoAssetId: null,
  version: 3,
  createdAt: '2026-10-29T00:00:00.000Z',
  updatedAt: '2026-10-29T00:00:00.000Z',
  languages: ['pl-PL'],
  currencies: ['PLN'],
  logoUrl: null,
};
const updateSpy = vi.fn();

vi.mock('../../../../packages/modules/sales_channels/src/admin/api/sales-channels-client', () => ({
  salesChannelsClient: {
    getByCode: async () => CHANNEL,
    update: (...args: unknown[]) => updateSpy(...args),
    create: vi.fn(),
    list: vi.fn(),
  },
}));

const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { SalesChannelEditPage } = await import(
  '../../../../packages/modules/sales_channels/src/admin/pages/SalesChannelEditPage'
);

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/sales_channels/i18n/en.json');
const core = read('../packages/modules/_i18n/i18n/en.json');
const SETTING = '/api/v1/admin/settings/sales_channels.time_zone';

function setting(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { code: 'sales_channels.time_zone', defaultValue: 'Europe/Warsaw', globalValue: null, valuesByChannel: [], ...over };
}

function renderPage(permissions: string[] = ['*']): void {
  renderWithSession(
    <MemoryRouter initialEntries={['/sales-channels/serwis-a']}>
      <Routes>
        <Route path="/sales-channels/:code" element={<SalesChannelEditPage />} />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: ['sales_channels'] }),
      contributions: [],
      bundle: { sales_channels: en, core },
    },
  );
}

const field = async (): Promise<HTMLSelectElement> => {
  const select = (await screen.findByLabelText(en['timeZone.label']!)) as HTMLSelectElement;
  await waitFor(() => expect(select).toBeEnabled());
  return select;
};
const saveButton = (): HTMLElement => screen.getByRole('button', { name: /^Save/ });

let answer: () => Promise<unknown>;
beforeEach(() => {
  answer = async () => setting();
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/dictionary/')) return { data: [] };
    if (url === SETTING) return answer();
    throw new Error(`unexpected request: ${url}`);
  });
  putSpy.mockReset().mockResolvedValue(setting());
  updateSpy.mockReset();
});
afterEach(() => cleanup());

describe("the channel's time zone", () => {
  it("shows the channel's own value, else the one for all channels, else the default", async () => {
    renderPage();
    expect((await field()).value).toBe('Europe/Warsaw');
    cleanup();

    answer = async () => setting({ globalValue: 'Europe/London' });
    renderPage();
    expect((await field()).value).toBe('Europe/London');
    cleanup();

    answer = async () =>
      setting({
        globalValue: 'Europe/London',
        valuesByChannel: [
          { salesChannelId: 'x', salesChannelCode: 'other', value: 'Asia/Tokyo' },
          { salesChannelId: CHANNEL.id, salesChannelCode: 'serwis-a', value: 'America/New_York' },
        ],
      });
    renderPage();
    expect((await field()).value).toBe('America/New_York');
  });

  it("is written for this channel alone by the page's Save", async () => {
    renderPage();
    fireEvent.change(await field(), { target: { value: 'America/New_York' } });
    expect(saveButton()).toHaveTextContent('Save 1 change');
    expect(putSpy).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy).toHaveBeenCalledWith(`${SETTING}/value`, {
      scope: 'subset',
      salesChannelCodes: ['serwis-a'],
      value: 'America/New_York',
    });
    expect(updateSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(saveButton()).toHaveTextContent(/^Save$/));
    expect((await field()).value).toBe('America/New_York');
  });

  it('says why a write was refused, and keeps the choice', async () => {
    putSpy.mockRejectedValue(
      new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Unknown zone.', requestId: 'r' } } as never),
    );
    renderPage();
    fireEvent.change(await field(), { target: { value: 'America/New_York' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getAllByText(/Unknown zone\./).length).toBeGreaterThan(0));
    expect((await field()).value).toBe('America/New_York');
    expect(saveButton()).toHaveTextContent('Save 1 change');
  });

  it('is plain text without settings:write, and absent without settings:read', async () => {
    renderPage(['sales_channels:read', 'sales_channels:write', 'settings:read']);
    expect(await screen.findByText('Europe/Warsaw')).toBeInTheDocument();
    expect(screen.queryByLabelText(en['timeZone.label']!)).toBeNull();
    cleanup();

    getSpy.mockClear();
    renderPage(['sales_channels:read', 'sales_channels:write']);
    await screen.findByRole('button', { name: /^Save/ });
    expect(screen.queryByText(en['timeZone.title']!)).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith(SETTING);
  });

  it('says it when the zone could not be read, and offers no change', async () => {
    answer = async () => {
      throw new Error('down');
    };
    renderPage();
    expect(await screen.findByText(en['timeZone.error.load']!)).toBeInTheDocument();
    expect(screen.getByLabelText(en['timeZone.label']!)).toBeDisabled();
  });
});
