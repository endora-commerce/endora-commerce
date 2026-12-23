import { createHash } from 'node:crypto';
import { PRODUCT_REVIEWS_SETTING_CODES as CODES, PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS as TAGS } from '@endora-commerce/contracts';
import type { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { ChannelReviewSettings } from './review-scope.js';

/**
 * What drops the storefront's cached reviews (`specs/215-product-reviews/` research R-19, FR-039).
 *
 * - **Every review event** drops the product's tag and the listing summaries.
 * - **A write that emits no event** — a reply set or removed, an author's edit of a review that stays
 *   published, an erasure — is dropped by its service after `commandBus.run` returns, through
 *   {@link ProductReviewsRevalidation.products}: a Command has no after-commit step of its own.
 * - **A change of a channel setting** the public answers depend on drops everything
 *   (`settings.value_changed`), and so does the maintenance run when the settings differ from the ones
 *   it last saw ({@link SettingsFingerprintPass}): a change made while this module was off reached no
 *   subscriber.
 *
 * Best-effort throughout: a storefront that cannot be reached fails no write, and the cached answer
 * expires on its own.
 */

/** The channel settings a public answer depends on. `blocked_terms` and `notify_pending` change none. */
export const PRODUCT_REVIEWS_CACHE_SETTING_CODES: readonly string[] = Object.freeze([
  CODES.CHANNEL_ENABLED,
  CODES.SUBMISSION_POLICY,
  CODES.MODERATION_MODE,
  CODES.CHANNEL_POOL,
  CODES.LANGUAGE_DISPLAY,
  CODES.PAGE_SIZE,
  CODES.LISTING_STARS,
  CODES.VERIFICATION_STATEMENT,
]);

/** Where the maintenance run keeps the fingerprint of the settings it last saw. */
export const PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY = 'product_reviews:maintenance:settings_fingerprint';

export interface ProductReviewsRevalidationDeps {
  readonly revalidator: () => Pick<StorefrontRevalidator, 'revalidate'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

export class ProductReviewsRevalidation {
  constructor(private readonly deps: ProductReviewsRevalidationDeps) {}

  /** The touched products and the listing summaries. */
  async products(productIds: readonly string[]): Promise<void> {
    if (productIds.length === 0) return;
    await this.drop([...new Set(productIds)].map(TAGS.product).concat(TAGS.summaries));
  }

  /** Every cached review answer. */
  async all(): Promise<void> {
    await this.drop([TAGS.all, TAGS.summaries]);
  }

  /** A `product_review.*.v1` payload: each carries the product it is about. */
  async onReviewEvent(payload: unknown): Promise<void> {
    const productId = (payload as { productId?: unknown } | null)?.productId;
    if (typeof productId !== 'string') return;
    await this.products([productId]);
  }

  /** A `settings.value_changed` payload. */
  async onSettingChanged(payload: unknown): Promise<void> {
    const code = (payload as { settingCode?: unknown } | null)?.settingCode;
    if (typeof code !== 'string' || !PRODUCT_REVIEWS_CACHE_SETTING_CODES.includes(code)) return;
    await this.all();
  }

  private async drop(tags: string[]): Promise<void> {
    try {
      await this.deps.revalidator().revalidate(tags);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // The tags name products only; the message is the transport's.
      this.deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'product_reviews: the storefront cache could not be revalidated; it expires on its own',
      );
    }
  }
}

/** A stable digest of the settings of every channel: the same settings answer the same value. */
export function settingsFingerprintOf(settings: Readonly<Record<string, ChannelReviewSettings>>): string {
  const ordered = Object.keys(settings)
    .sort()
    .map((channelId) => {
      const channel = settings[channelId] as unknown as Record<string, unknown>;
      return [channelId, Object.keys(channel).sort().map((key) => [key, channel[key]])];
    });
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

export interface FingerprintStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

export interface SettingsFingerprintPassDeps {
  /** Redis, when the process has one; without it there is nothing to remember and nothing to compare. */
  readonly store: () => FingerprintStore | undefined;
  /** The current settings of every channel. */
  readonly current: () => Promise<Record<string, ChannelReviewSettings>>;
  readonly revalidation: Pick<ProductReviewsRevalidation, 'all'>;
}

/** The maintenance run's settings check (re-review N-new-6). */
export class SettingsFingerprintPass {
  constructor(private readonly deps: SettingsFingerprintPassDeps) {}

  async hasWork(_now: Date): Promise<boolean> {
    const store = this.deps.store();
    if (!store) return false;
    const [stored, current] = await Promise.all([store.get(PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY), this.deps.current()]);
    return stored !== settingsFingerprintOf(current);
  }

  async run(_now: Date): Promise<void> {
    const store = this.deps.store();
    if (!store) return;
    const fingerprint = settingsFingerprintOf(await this.deps.current());
    await this.deps.revalidation.all();
    await store.set(PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY, fingerprint);
  }
}
