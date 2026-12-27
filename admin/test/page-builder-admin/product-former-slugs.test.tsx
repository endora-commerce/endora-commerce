import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { Config, CustomField } from '@puckeditor/core';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getCatalogPreviewApi } from '@endora-commerce/cms-components/utils/catalog-preview-bridge';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #3088 — a document keeps the product slug it was saved with. The builders read the products
 * of a selection by those slugs, so one whose key changed since is named in the field, ticked in the
 * dialog and drawn in the canvas; the document is rewritten only when an editor changes the choice.
 */

const get = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (path: string) => get(path), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

let puckConfig: Config | null = null;

vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  function Probe({ config }: { config: Config }): ReactElement {
    puckConfig = config;
    return <output data-testid="puck" />;
  }
  return { ...actual, Puck: Probe };
});

vi.mock('../../../packages/page-builder-admin/src/chrome/cms-page-builder-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../packages/page-builder-admin/src/chrome/cms-page-builder-api');
  return {
    ...actual,
    getPageBuilderColorPalette: vi.fn(async () => []),
    getPageBuilderDescriptor: vi.fn(async () => ({ schemaVersion: 1, components: [], categories: [] })),
  };
});

vi.mock('../../../packages/page-builder-admin/src/email/email-templates-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../packages/page-builder-admin/src/email/email-templates-api');
  return { ...actual, getEmailBranding: vi.fn(async () => ({ logoUrl: '' })) };
});

const { EmailEditorPane } = await import('../../../packages/page-builder-admin/src/email/EmailEditorPane');
const { createProductSlugField, createProductSlugsField } = await import('../../../packages/page-builder-admin/src/chrome/CatalogPickers');
const { fetchStoredProducts } = await import('../../../packages/page-builder-admin/src/chrome/stored-products');
const { AdminCatalogPreviewProvider } = await import('../../../packages/modules/cms/src/admin/components/AdminCatalogPreviewProvider');

const DRILL = { id: 'p1', slug: 'drill', formerSlugs: ['old-drill'], name: 'Drill', sku: 'D-1' };
const SAW = { id: 'p2', slug: 'saw', name: 'Saw', sku: 'S-1' };

/** The admin list: by stored slugs with the earlier keys, and a page of the catalogue without them. */
function answer(path: string): unknown {
  if (path.startsWith('/api/v1/admin/i18n/bundles')) return { data: { language: 'en', bundles: { core: {} } } };
  if (!path.startsWith('/api/v1/admin/catalog/products?')) return { data: [] };
  const slugs = new URLSearchParams(path.split('?')[1]).get('slugs')?.split(',');
  if (!slugs) return { data: [{ ...DRILL, formerSlugs: undefined }, SAW], pagination: { total: 2 } };
  return { data: [DRILL, SAW].filter((p) => slugs.some((slug) => slug === p.slug || (p as typeof DRILL).formerSlugs?.includes(slug))) };
}

beforeEach(() => {
  get.mockImplementation(async (path: string) => answer(path));
});

afterEach(() => {
  cleanup();
  get.mockReset();
  puckConfig = null;
});

function renderField(field: unknown, value: unknown, onChange: (value: unknown) => void): void {
  const custom = field as CustomField<unknown>;
  const Render = custom.render as unknown as (props: Record<string, unknown>) => ReactElement;
  renderWithI18n(<Render value={value} onChange={onChange} field={custom} name="f" id="f" />, shippedCoreBundle('en'));
}

describe('a stored former slug in the product pickers (#3088)', () => {
  it('several products: named in the field, ticked in the dialog, and one click takes it out', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderField(createProductSlugsField(), ['old-drill', 'saw', 'deleted'], onChange);
    expect(await screen.findByText('Drill (D-1)')).toBeInTheDocument();
    expect(screen.getByText('Saw (S-1)')).toBeInTheDocument();
    expect(screen.getByText('deleted')).toBeInTheDocument();
    expect(screen.queryByText('old-drill')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Select products' }));
    const dialog = await screen.findByRole('dialog');
    const drill = await within(dialog).findByRole('checkbox', { name: /Drill/ });
    expect(drill).toBeChecked();
    expect(onChange).not.toHaveBeenCalled();

    await user.click(drill);
    expect(drill).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Apply selection' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['saw', 'deleted']);
  });

  it('one product: named in the field and selected in the dialog', async () => {
    const user = userEvent.setup();
    renderField(createProductSlugField(), 'old-drill', vi.fn());
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('Drill (D-1)'));
    await user.click(screen.getByRole('button', { name: 'Select' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('radio', { name: /Drill/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Saw/ })).not.toBeChecked();
  });

  it('a selection that cannot be read shows its slugs, and the dialog still opens', async () => {
    const user = userEvent.setup();
    get.mockImplementation(async (path: string) => {
      if (path.includes('slugs=')) throw new Error('no answer');
      return answer(path);
    });
    renderField(createProductSlugsField(), ['saw'], vi.fn());
    await user.click(screen.getByRole('button', { name: 'Select products' }));
    expect(await within(await screen.findByRole('dialog')).findByRole('checkbox', { name: /Saw/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Remove saw' })).toBeInTheDocument();
  });

  it('a long selection is read in parts of 50, each slug once', async () => {
    const slugs = Array.from({ length: 60 }, (_, i) => `p-${i}`);
    await fetchStoredProducts([...slugs, 'p-0', '']);
    const asked = get.mock.calls.map(([path]) => new URLSearchParams(String(path).split('?')[1]).get('slugs')!.split(','));
    expect(asked.map((part) => part.length)).toEqual([50, 10]);
    expect(asked.flat()).toEqual(slugs);
  });
});

describe('a stored former slug in the canvases (#3088)', () => {
  it('the page canvas draws the product, once, in the order of the block', async () => {
    renderWithI18n(<AdminCatalogPreviewProvider><span /></AdminCatalogPreviewProvider>, shippedCoreBundle('en'));
    await waitFor(() => expect(getCatalogPreviewApi()).toBeTruthy());
    const products = await getCatalogPreviewApi()!.fetchProductsBySlugs(['saw', 'old-drill', 'drill', 'deleted']);
    expect(products.map((product) => product.slug)).toEqual(['saw', 'drill']);
  });

  it('the e-mail card names the product, and never another one the key resembles', async () => {
    renderWithI18n(
      withSession(
        <EmailEditorPane data={{ root: { props: {} }, content: [] }} onChange={() => undefined} editorKey="pb3088" previewLanguage="en-US" />,
        { session: adminSession({ permissions: ['*'], preferredLanguage: 'en' }), presence: modulePresence({ present: ['transactional_emails'] }) },
      ),
      shippedCoreBundle('en'),
    );
    await screen.findByTestId('puck');
    const resolve = async (productSlug: string): Promise<unknown> => {
      const card = puckConfig!.components['catalog.EmailProductCard']!;
      return ((await card.resolveData!({ props: { productSlug } } as never, { lastData: null, changed: {} } as never)) as { props: unknown }).props;
    };
    expect(await resolve('old-drill')).toMatchObject({ productSlug: 'old-drill', productId: 'p1', title: 'Drill', sku: 'D-1' });
    expect(await resolve('dril')).toMatchObject({ productId: '', title: 'dril' });
  });
});
