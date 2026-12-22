import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2602 — the sales-channel list and an entity's channel membership name
 * a channel in the admin's language, which is any enabled language, rather
 * than in English first.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { SalesChannelsListPage } = await import(
  '../../../../packages/modules/sales_channels/src/admin/pages/SalesChannelsListPage'
);
const { EntityChannelMembership } = await import(
  '../../../../packages/modules/sales_channels/src/admin/components/EntityChannelMembership'
);

const CHANNEL = {
  id: '00000000-0000-4000-8000-0000000000c1',
  code: 'web',
  name: { 'en-US': 'Web store', 'de-DE': 'Webshop' },
  active: true,
  systemDefault: false,
  languages: ['de-DE'],
  defaultLanguage: 'de-DE',
  currencies: ['EUR'],
  defaultCurrency: 'EUR',
  version: 1,
};

function renderInGerman(ui: ReactElement): ReturnType<typeof render> {
  return render(
    <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
      {withSession(<MemoryRouter>{ui}</MemoryRouter>, {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['sales_channels'] }),
      })}
    </TranslationProvider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url.includes('/by-entity/')) {
      return { entityType: 'product', entityId: 'p-1', channels: [CHANNEL] };
    }
    return { items: [CHANNEL], page: 1, pageSize: 20, total: 1 };
  });
});

describe('sales channel lists — admin language (#2602)', () => {
  it('names the channels in German in the channel list', async () => {
    renderInGerman(<SalesChannelsListPage />);

    expect((await screen.findAllByText('Webshop')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Web store')).toHaveLength(0);
  });

  it("names an entity's channels in German in its membership", async () => {
    renderInGerman(<EntityChannelMembership entityType="product" entityId="p-1" readOnly />);

    expect(await screen.findByText('Webshop')).toBeInTheDocument();
    expect(screen.queryByText('Web store')).toBeNull();
  });
});
