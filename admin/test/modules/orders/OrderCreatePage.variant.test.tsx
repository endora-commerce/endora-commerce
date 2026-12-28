import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StrictMode, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { orgSalesChannels } from './org-sales-channels';

/**
 * Issue #3558 — the admin create-order page asks for the variant of a product sold in variants: the
 * order cannot be created before every such line names one, and the request carries it.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});

const { OrderCreatePage } = await import('../../../../packages/modules/orders/src/admin/pages/OrderCreatePage');

type Language = 'en' | 'pl';

const REPO_ROOT = resolve(process.cwd(), '..');

function coreEntries(language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n', `${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

const ORDERS = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/modules/orders/i18n/en.json'), 'utf8')) as Record<string, string>;
const ENTRIES: Record<Language, Record<string, string>> = { en: coreEntries('en'), pl: coreEntries('pl') };

function tr(language: Language, key: string, params: Record<string, string | number> = {}): string {
  const template = ENTRIES[language][key];
  if (template === undefined) throw new Error(`missing ${language} key ${key}`);
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name]));
}

// ---------------------------------------------------------------- fakes

const LIST_PATH = '/api/v1/admin/catalog/products';
const CATALOG = [
  { id: 'a01', sku: 'SKU-A01', slug: 'a01', name: 'Bolt', status: 'active', type: 'configurable' },
  { id: 'a02', sku: 'SKU-A02', slug: 'a02', name: 'Nut', status: 'active', type: 'simple' },
];

function serveCatalog(url: string): unknown {
  const q = (new URLSearchParams(url.split('?')[1] ?? '').get('q') ?? '').toLowerCase();
  const rows = CATALOG.filter(
    (p) => q === '' || p.sku.toLowerCase().includes(q) || p.name.toLowerCase().includes(q),
  );
  return {
    data: rows,
    pagination: { page: 0, pageSize: 20, total: rows.length },
    counts: { all: rows.length, active: rows.length, inactive: 0, archived: 0 },
  };
}

interface PreviewBody {
  items: Array<{ productId: string; variantId?: string; quantity: number }>;
}

function servePreview(body: PreviewBody): unknown {
  const lines = body.items.map((it) =>
    ({ productId: it.productId, quantity: it.quantity, unitPrice: '10.00', currency: 'PLN', lineTotal: 10 * it.quantity }),
  );
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  return {
    data: {
      lines,
      summary: { subtotal, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, total: subtotal, currency: 'PLN' },
      messages: [],
    },
  };
}

const CUSTOMER = { id: 'cust-1', email: 'jan@acme.test', firstName: 'Jan', lastName: 'Kowalski', organizationName: 'Acme', organizationId: 'org-1' };

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.includes('/addresses')) return Promise.resolve({ data: { personal: [], organization: [] } });
    if (path === '/api/v1/admin/customers/cust-1') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path === `${LIST_PATH}/a01/variants`) return Promise.resolve({ data: [{ id: 'v-red', sku: 'BOLT-RED', variantAttributeValues: {} }] });
    if (path.startsWith(`${LIST_PATH}?`)) return Promise.resolve(serveCatalog(path));
    if (path.startsWith(`${LIST_PATH}/`)) {
      const row = CATALOG.find((p) => p.id === path.slice(LIST_PATH.length + 1));
      return row ? Promise.resolve({ data: row }) : Promise.reject(new Error('not found'));
    }
    if (path.endsWith('/sales-channels')) {
      return Promise.resolve(orgSalesChannels([{ id: 'chan-1', code: 'CH', name: { 'en-US': 'Channel 1' }, active: true }]));
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body: unknown) => {
    if (path.endsWith('/orders/preview')) return Promise.resolve(servePreview(body as PreviewBody));
    return Promise.resolve({ data: { id: 'new-order-1' } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage(language: Language): ReturnType<typeof render> {
  const ui: ReactElement = (
    <StrictMode>
      {withSession(
        <MemoryRouter initialEntries={['/orders/new?customerAccountId=cust-1&salesChannelId=chan-1']}>
          <OrderCreatePage />
        </MemoryRouter>,
        {
          session: adminSession({ permissions: ['*'] }),
          presence: modulePresence({ present: ['orders', 'quick_order'] }),
        },
      )}
    </StrictMode>
  );
  return render(
    <TranslationProvider language={language} initialBundle={{ core: ENTRIES[language], orders: ORDERS }}>
      {ui}
    </TranslationProvider>,
  );
}

async function quickAdd(user: ReturnType<typeof userEvent.setup>, language: Language, name: string): Promise<void> {
  // Items shows once the customer's Organization's channels are read and the
  // link's channel is among them (issue #515).
  const quick = await screen.findByRole('combobox', { name: tr(language, 'orderCreate.items.quickSearch') });
  await user.clear(quick);
  await user.type(quick, name);
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

describe('OrderCreatePage — a product sold in variants (#3558)', () => {
  it('asks for the variant and sends it to the preview; a simple product is not asked about', async () => {
    const user = userEvent.setup();
    renderPage('en');
    await quickAdd(user, 'en', 'Nut');
    await quickAdd(user, 'en', 'Bolt');
    const previews = (): PreviewBody[] =>
      postSpy.mock.calls.filter(([path]) => String(path).endsWith('/orders/preview')).map(([, body]) => body as PreviewBody);

    const selects = await screen.findAllByRole('combobox', { name: 'Variant of Bolt' });
    expect(selects).toHaveLength(1);
    expect(screen.queryByRole('combobox', { name: 'Variant of Nut' })).toBeNull();

    await user.selectOptions(selects[0]!, 'v-red');
    await waitFor(() =>
      expect(previews().at(-1)?.items).toEqual([
        { productId: 'a02', quantity: 1 },
        { productId: 'a01', variantId: 'v-red', quantity: 1 },
      ]),
    );
  });
});
