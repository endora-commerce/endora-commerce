import type { ProductCardButtonsConfig } from '../commerce-permissions';
import { apiGet, type RequestContext } from './client';

/** The channel's product-card toggles; on a store closed to anonymous visitors, read as the buyer. */
export async function getProductCardButtons(ctx: RequestContext): Promise<ProductCardButtonsConfig> {
  const { data } = await apiGet<{ data: ProductCardButtonsConfig }>(
    '/api/v1/storefront/settings/product-card-buttons',
    ctx,
    { revalidate: 60 },
  );
  return data;
}
