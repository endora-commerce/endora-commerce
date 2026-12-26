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
 * Issue #3087 — the 0.117.0 upgrade replaces category slugs outside the key grammar, and stored
 * documents keep the old one. The builders show such a category as chosen: by name in the field,
 * ticked in the dialog, and in the canvas; the document is not rewritten until an editor changes
 * the selection.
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
const { createCategorySlugField, createCategorySlugsField } = await import('../../../packages/page-builder-admin/src/chrome/CatalogPickers');
const { AdminCatalogPreviewProvider } = await import('../../../packages/modules/cms/src/admin/components/AdminCatalogPreviewProvider');

const DRILLS = { id: 'c1', slug: 'wiertarki-html', formerSlugs: ['wiertarki.html'], parentCategoryId: null, sortOrder: 0, name: { 'en-US': 'Drills' }, mainImageAssetId: null };
const GARDEN = { id: 'c2', slug: 'ogrod', parentCategoryId: null, sortOrder: 1, name: { 'en-US': 'Garden' }, mainImageAssetId: null };

beforeEach(() => {
  get.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/catalog/categories')) return { data: [DRILLS, GARDEN] };
    if (path.startsWith('/api/v1/admin/i18n/bundles')) return { data: { language: 'en', bundles: { core: {} } } };
    return { data: [] };
  });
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

describe('a stored former slug in the category pickers (#3087)', () => {
  it('several categories: named in the field, ticked in the dialog, and one click takes it out', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderField(createCategorySlugsField(), ['wiertarki.html', 'ogrod'], onChange);
    expect(await screen.findByText('Drills')).toBeInTheDocument();
    expect(screen.queryByText('wiertarki.html')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Select categories' }));
    const dialog = await screen.findByRole('dialog');
    const drills = await within(dialog).findByRole('checkbox', { name: 'Drills' });
    expect(drills).toBeChecked();
    expect(onChange).not.toHaveBeenCalled();

    await user.click(drills);
    expect(drills).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['ogrod']);
  });

  it('one category: named in the field and selected in the dialog', async () => {
    const user = userEvent.setup();
    renderField(createCategorySlugField(), 'wiertarki.html', vi.fn());
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('Drills'));
    await user.click(screen.getByRole('button', { name: 'Select' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('radio', { name: 'Drills' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: 'Garden' })).not.toBeChecked();
  });
});

describe('a stored former slug in the canvases (#3087)', () => {
  it('the page canvas reads the former slugs with the tree', async () => {
    renderWithI18n(<AdminCatalogPreviewProvider><span /></AdminCatalogPreviewProvider>, shippedCoreBundle('en'));
    await waitFor(() => expect(getCatalogPreviewApi()).toBeTruthy());
    const tree = await getCatalogPreviewApi()!.fetchCategoryTree();
    expect(tree.map(({ slug, formerSlugs }) => ({ slug, formerSlugs }))).toEqual([
      { slug: 'wiertarki-html', formerSlugs: ['wiertarki.html'] },
      { slug: 'ogrod', formerSlugs: undefined },
    ]);
  });

  it('the e-mail category grid keeps the card, with the name and the current key', async () => {
    renderWithI18n(
      withSession(
        <EmailEditorPane data={{ root: { props: {} }, content: [] }} onChange={() => undefined} editorKey="pb3087" previewLanguage="en-US" />,
        { session: adminSession({ permissions: ['*'], preferredLanguage: 'en' }), presence: modulePresence({ present: ['transactional_emails'] }) },
      ),
      shippedCoreBundle('en'),
    );
    await screen.findByTestId('puck');
    const grid = puckConfig!.components['catalog.EmailCategoryGrid']!;
    const { props } = (await grid.resolveData!({ props: { categorySlugs: ['wiertarki.html'] } } as never, {} as never)) as {
      props: { categorySlugs: string[]; items: Array<Record<string, string>> };
    };
    expect(props.categorySlugs).toEqual(['wiertarki.html']);
    expect(props.items).toHaveLength(1);
    // The address is built when the e-mail is sent, for its channel (#3269).
    expect(props.items[0]).toMatchObject({ categoryId: 'c1', categorySlug: 'wiertarki-html', title: 'Drills', href: '' });
  });
});
