import {
  isUuidShape,
  productPath,
  sameLanguage,
  scopeLanguageOf,
  storefrontPagePath,
  type CatalogCategoryReadPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductUrlKeyReadPort,
  type CatalogStorefrontLinkPort,
  type CatalogStorefrontLinks,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';

export interface StorefrontLinkServiceDeps {
  readonly channels: Pick<SalesChannelResolutionPort, 'getById' | 'getSystemDefault'>;
  readonly urlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  readonly availability: Pick<CatalogProductAvailabilityPort, 'describeChannelAvailability'>;
  readonly categories: Pick<CatalogCategoryReadPort, 'reachableStorefrontPaths'>;
  /** The address of a channel's shop, by the platform's one rule (`createStorefrontAddressResolver`). */
  readonly storefrontAddress: (salesChannelId: string) => Promise<string>;
}

/** Issue #3269 — `catalogStorefrontLinkPort`; the rules are on the port. */
export class StorefrontLinkService implements CatalogStorefrontLinkPort {
  constructor(private readonly deps: StorefrontLinkServiceDeps) {}

  async links(input: Parameters<CatalogStorefrontLinkPort['links']>[0]): Promise<CatalogStorefrontLinks> {
    // The ids come out of stored content, where nothing holds them to a shape.
    const productIds = [...new Set(input.productIds)].filter(isUuidShape);
    const categoryIds = [...new Set(input.categoryIds)].filter(isUuidShape);
    const products = new Map<string, string>();
    const categories = new Map<string, string>();
    if (productIds.length === 0 && categoryIds.length === 0) return { products, categories };

    const { channels } = this.deps;
    const channel =
      (input.salesChannelId ? await channels.getById(input.salesChannelId) : null) ?? (await channels.getSystemDefault());
    const languageCode = scopeLanguageOf(channel, input.language);
    const base = await this.deps.storefrontAddress(channel.id);

    if (productIds.length > 0) {
      const described = await this.deps.availability.describeChannelAvailability(productIds, channel.id);
      const live = productIds.filter((id) =>
        described.get(id)?.liveLanguages.some((code) => sameLanguage(code, languageCode)),
      );
      const keys = await this.deps.urlKeys.effectiveKeys(live, channel.id);
      for (const id of live) {
        const key = keys.get(id)?.get(languageCode);
        if (key) products.set(id, `${base}${productPath({ key, languageCode, channel })}`);
      }
    }
    if (categoryIds.length > 0) {
      for (const [id, paths] of await this.deps.categories.reachableStorefrontPaths(categoryIds, channel.id)) {
        const path = paths.get(languageCode);
        if (path) categories.set(id, `${base}${storefrontPagePath({ path, languageCode, channel })}`);
      }
    }
    return { products, categories };
  }
}
