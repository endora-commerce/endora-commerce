import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { expectNoAxeViolations } from '../../helpers/axe';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import catalog from '../../../../packages/modules/catalog/i18n/en.json';

/** Issue #377 — which variants an image of the product shows, on the *Variants* tab. */
const put = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { put: (...args: unknown[]) => put(...args) },
}));
const { ProductVariantImagesSection } = await import('../../../../packages/modules/catalog/src/admin/components/ProductVariantImagesSection');

const { galleryItemName } = await import('../../../../packages/modules/catalog/src/admin/components/ProductGallerySection');

const IMAGES = ['front', 'warm'].map((id) => ({ id, name: `Image ${id}`, url: `/assets/${id}.jpg` }));
const variant = (id: string, galleryItemIds: string[] = []) => ({ id, label: `Colour ${id}`, galleryItemIds });

/** Stores what is written, as the server does. */
function Section({ start, readOnly = false, images = IMAGES }: { start: ReturnType<typeof variant>[]; readOnly?: boolean; images?: typeof IMAGES }): ReactNode {
  const [variants, setVariants] = useState(start);
  return (
    <ProductVariantImagesSection
      productId="p1"
      images={images}
      variants={variants}
      readOnly={readOnly}
      onChanged={async () => {
        const [url, { variantIds }] = put.mock.calls.at(-1) as [string, { variantIds: string[] }];
        const image = url.split('/').at(-2)!;
        setVariants((held) =>
          held.map((v) => ({ ...v, galleryItemIds: [...v.galleryItemIds.filter((id) => id !== image), ...(variantIds.includes(v.id) ? [image] : [])] })),
        );
      }}
    />
  );
}
const show = (props: Parameters<typeof Section>[0]) => renderWithI18n(<Section {...props} />, { core, catalog }).container;
const row = (image: string) => within(screen.getByText(`Image ${image}`).closest('li')!);
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  put.mockReset();
  put.mockResolvedValue(undefined);
});

describe('the images of the variants', () => {
  it('says for each image which variants it shows, and which variants have none', async () => {
    const container = show({ start: [variant('red', ['warm']), variant('blue')] });
    expect(row('front').getByText('Not chosen for any variant')).toBeTruthy();
    expect(row('warm').getByText('Colour red', { selector: 'p' })).toBeTruthy();
    const note = screen.getByText(/^Variants without an image of their own/);
    expect(within(note.parentElement!).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Colour blue']);
    await expectNoAxeViolations(container);
  });

  it('names no variant as missing an image while no image is chosen for any', () => {
    show({ start: [variant('red'), variant('blue')] });
    expect(screen.queryByText(/^Variants without an image/)).toBeNull();
  });

  it('writes the chosen variants once they are applied', async () => {
    show({ start: [variant('red', ['warm']), variant('blue')] });
    expect(button('Apply variants of Image warm')).toHaveProperty('disabled', true);
    fireEvent.click(button('Variants of Image warm'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Colour blue' }));
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(button('Apply variants of Image warm'));
    await screen.findByText('Variants of Image warm saved.');
    expect(put.mock.calls).toEqual([['/api/v1/admin/catalog/products/p1/gallery/warm/variants', { variantIds: ['red', 'blue'] }]]);
    expect(row('warm').getAllByText('All variants')).toHaveLength(2);
    expect(button('Apply variants of Image warm')).toHaveProperty('disabled', true);
  });

  it('chooses all variants with one press and one write', async () => {
    show({ start: ['a', 'b', 'c', 'd', 'e'].map((id) => variant(id)) });
    fireEvent.click(button('All variants for Image front'));
    await waitFor(() => expect(button('All variants for Image front')).toHaveProperty('disabled', true));
    expect(put.mock.calls).toEqual([['/api/v1/admin/catalog/products/p1/gallery/front/variants', { variantIds: ['a', 'b', 'c', 'd', 'e'] }]]);
  });

  it('counts the variants of an image when there are many', () => {
    show({ start: [...['a', 'b', 'c', 'd'].map((id) => variant(id, ['warm'])), variant('e')] });
    expect(row('warm').getByText('4 of 5 variants')).toBeTruthy();
  });

  it('keeps the choice when the write is refused', async () => {
    put.mockRejectedValue(new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'Not a variant of this product.' } } as never));
    show({ start: [variant('red'), variant('blue')] });
    fireEvent.click(button('Variants of Image warm'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Colour blue' }));
    fireEvent.click(button('Apply variants of Image warm'));
    await screen.findByText('Not a variant of this product.');
    expect(button('Apply variants of Image warm')).toHaveProperty('disabled', false);
  });

  it('only shows the choice to an administrator who may not change it, and asks for images first', () => {
    show({ start: [variant('red', ['warm'])], readOnly: true });
    expect(screen.queryByRole('button')).toBeNull();
    show({ start: [variant('red')], images: [] });
    expect(screen.getByText(/^The product has no images yet/)).toBeTruthy();
  });
});

describe('galleryItemName', () => {
  const t = (key: string, values: Record<string, string> = {}): string =>
    Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), (catalog as Record<string, string>)[key]!);

  it('is the place in the gallery with the file, and the place alone for an image kept in its address', () => {
    expect(galleryItemName(t, 0, '/assets/red%20bolt.png?v=2')).toBe('Image 1 · red bolt.png');
    expect(galleryItemName(t, 1, 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe('Image 2');
  });
});
