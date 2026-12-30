import type { ProductVariant } from '@endora-commerce/contracts';
import type { VariantSelection } from './variant-selection';

type ProductGallery<T> = readonly (T & { id: string; labels: readonly string[] })[];

/** Issue #377 — the images chosen for one of `variants`, in the gallery's order; the whole gallery when there is none. */
export function galleryOfVariants<T>(gallery: ProductGallery<T>, variants: readonly ProductVariant[]): Array<ProductGallery<T>[number]> {
  const shown = new Set(variants.flatMap((variant) => variant.galleryItemIds ?? []));
  const images = gallery.filter(({ id }) => shown.has(id));
  return images.length > 0 ? images : [...gallery];
}

/** The variants the images follow: the one that is bought, or those a choice in progress leaves; none before a choice. */
export function variantsToShow(selection: VariantSelection | null, chosen: ProductVariant | null): readonly ProductVariant[] {
  if (chosen) return [chosen];
  return selection?.axes.some((axis) => axis.chosen !== null && axis.options.length > 1) ? selection.fitting : [];
}

/** The image a gallery opens with: the base image, else the first. */
export function openingImage<T>(gallery: ProductGallery<T>): ProductGallery<T>[number] | undefined {
  return gallery.find(({ labels }) => labels.includes('base_image')) ?? gallery[0];
}
