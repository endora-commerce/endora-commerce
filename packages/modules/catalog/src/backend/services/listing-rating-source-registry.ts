import type {
  CatalogListingRatingSourceRegistryPort,
  ListingRatedProducts,
  ListingRatingSource,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';

export interface ListingRatingSourceRegistryDeps {
  readonly isPresent: (moduleId: string) => boolean;
  readonly log: Pick<PlatformLogger, 'error'>;
}

/** What the listing asks: whether it may be ordered by rating, and the rated products. */
export interface ListingRatingReads {
  offered(channelId: string): Promise<boolean>;
  ratedProducts(input: { readonly channelId: string; readonly languageCode: string }): Promise<ListingRatedProducts | null>;
}

/**
 * `catalogListingRatingSourceRegistry` (issue #2678) — where the `-rating` order of a listing comes
 * from. This module knows no ratings: the module that owns them registers a source at boot, whether
 * or not it is on, and its presence is asked at every read. With no source, or its module off, no
 * listing offers the order.
 */
export class ListingRatingSourceRegistry implements CatalogListingRatingSourceRegistryPort, ListingRatingReads {
  #source: ListingRatingSource | null = null;

  constructor(private readonly deps: ListingRatingSourceRegistryDeps) {}

  register(source: ListingRatingSource): void {
    if (this.#source !== null) {
      this.deps.log.error(
        { module: 'catalog', contributorModuleId: source.contributorModuleId, registered: this.#source.contributorModuleId },
        'catalog: a second source of listing ratings was refused; the first one stays',
      );
      return;
    }
    this.#source = source;
  }

  #present(): ListingRatingSource | null {
    return this.#source !== null && this.deps.isPresent(this.#source.contributorModuleId) ? this.#source : null;
  }

  async offered(channelId: string): Promise<boolean> {
    return (await this.#present()?.offered(channelId)) ?? false;
  }

  async ratedProducts(input: { readonly channelId: string; readonly languageCode: string }): Promise<ListingRatedProducts | null> {
    return (await this.#present()?.ratedProducts(input)) ?? null;
  }
}
