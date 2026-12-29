import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2602 — the bulk-edit dialog and the product's attachments name sales
 * channels, attribute sets, attributes and attachment types in the admin's
 * language, which is any enabled language. A German admin used to read the
 * English (or Polish) name although a German one was stored.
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

const { ProductsBulkEditDialog } = await import(
  '../../../../packages/modules/catalog/src/admin/components/ProductsBulkEditDialog'
);
const { AttachmentsSection } = await import(
  '../../../../packages/modules/catalog/src/admin/components/ProductAttachmentsSection'
);
const { ProductEditorContextProvider } = await import(
  '../../../../packages/modules/catalog/src/admin/components/editor/editor-context'
);
const { initialEditorState } = await import('../../../../packages/modules/catalog/src/admin/lib/scoped-editor-store');

function renderInGerman(ui: ReactElement): ReturnType<typeof render> {
  return render(
    <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
      <MemoryRouter>{ui}</MemoryRouter>
    </TranslationProvider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('ProductsBulkEditDialog — admin language (#2602)', () => {
  it('names channels, attribute sets and attributes in German for a German admin', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path.includes('attributes/by-flag')) {
        return Promise.resolve({
          data: {
            items: [
              {
                id: 'a-1',
                key: 'colour',
                label: { 'en-US': 'Colour', 'de-DE': 'Farbe' },
                labelDefault: 'Kolor',
                valueType: 'text',
              },
            ],
          },
        });
      }
      if (path.includes('sales-channels')) {
        return Promise.resolve({
          items: [{ id: 'ch-1', code: 'web', name: { 'en-US': 'Web store', 'pl-PL': 'Sklep', 'de-DE': 'Webshop' } }],
        });
      }
      if (path.includes('attribute-sets')) {
        return Promise.resolve({
          data: [{ id: 's-1', code: 'tools', name: { 'en-US': 'Tools', 'de-DE': 'Werkzeuge' } }],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderInGerman(<ProductsBulkEditDialog productIds={['11111111-2222-4333-8444-555555555551']} onClose={vi.fn()} />);

    // The channel checklist and the scoped-status channel choice both name it.
    expect((await screen.findAllByText('Webshop')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Web store')).toHaveLength(0);
    expect(screen.getByRole('option', { name: 'Werkzeuge' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Farbe' })).toBeInTheDocument();
  });

  it('shows a channel named in another language only under that name, not its code', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path.includes('sales-channels')) {
        return Promise.resolve({ items: [{ id: 'ch-2', code: 'pl-shop', name: { 'es-ES': 'Tienda' } }] });
      }
      if (path.includes('attributes/by-flag')) return Promise.resolve({ data: { items: [] } });
      return Promise.resolve({ data: [] });
    });

    renderInGerman(<ProductsBulkEditDialog productIds={['11111111-2222-4333-8444-555555555551']} onClose={vi.fn()} />);

    expect((await screen.findAllByText('Tienda')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('pl-shop')).toHaveLength(0);
  });
});

describe('AttachmentsSection — admin language (#2602)', () => {
  it('names the attachment types in German for a German admin', async () => {
    getSpy.mockResolvedValue({
      data: [
        { id: 't-1', code: 'manual', name: { 'en-US': 'Manual', 'de-DE': 'Handbuch' }, position: 0 },
        { id: 't-2', code: 'sheet', name: { 'pl-PL': 'Karta' }, position: 1 },
      ],
    });
    const state = {
      ...initialEditorState({ level: 'global' }),
      busy: false,
      data: { attachments: [] } as unknown as NonNullable<ReturnType<typeof initialEditorState>['data']>,
    };
    const value = {
      productId: 'p-1',
      state,
      dispatch: vi.fn(),
      readOnly: false,
      scopeLabel: 'Global',
      parentScopeLabel: '',
      jumpTo: vi.fn(),
      refreshFamily: vi.fn(async () => undefined),
      missingText: (): undefined => undefined,
      afterCopy: vi.fn(),
      reloadDiscarding: vi.fn(),
      saveSession: {} as never,
      stockDrafts: new Map(),
      setStockDrafts: vi.fn(),
    };

    renderInGerman(
      <ProductEditorContextProvider value={value}>
        <AttachmentsSection />
      </ProductEditorContextProvider>,
    );

    const select = await screen.findByRole('combobox');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['—', 'Handbuch', 'Karta']);
  });
});
