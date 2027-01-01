import { z } from 'zod';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  productReviewChannelPoolSchema,
  productReviewLanguageDisplaySchema,
  productReviewModerationModeSchema,
  productReviewSubmissionPolicySchema,
  type ProductReviewChannelPool,
  type ProductReviewLanguageDisplay,
  type ProductReviewModerationMode,
  type ProductReviewSubmissionPolicy,
} from '@endora-commerce/contracts';
import { primaryLanguage } from './rating-summary.service.js';
import { readVerificationStatement, type VerificationStatement } from './verification-statement.js';

/**
 * How one sales channel offers reviews, and which channels' reviews a read on it shows
 * (`specs/215-product-reviews/` research R-7, R-8; FR-003, FR-030 – FR-032; Principle XII).
 *
 * Every read starts from the **resolved request channel**. A channel id that is not there — null,
 * undefined or empty — is refused before anything is read, so no query is ever made "for all
 * channels" by accident. A pool is `own` (the channel alone) or `shared` (every channel whose pool
 * is `shared`); the request channel is always in its own pool and never in another's unless both
 * share.
 */

/** The fewest and the most reviews one page shows (FR-003). */
export const PAGE_SIZE_MIN = 1;
export const PAGE_SIZE_MAX = 50;

export interface ChannelReviewSettings {
  /** `channel_enabled`: the channel offers reviews at all. */
  readonly offered: boolean;
  readonly submissionPolicy: ProductReviewSubmissionPolicy;
  readonly moderationMode: ProductReviewModerationMode;
  readonly pool: ProductReviewChannelPool;
  readonly languageDisplay: ProductReviewLanguageDisplay;
  /** Clamped to 1–50 at read. */
  readonly pageSize: number;
  readonly listingStars: boolean;
  /** The operator's statement by language; empty when none is set or the stored one is invalid (FR-090). */
  readonly verificationStatement: VerificationStatement;
}

export interface ReviewScopeDeps {
  /** `settingsReadPort.get`, resolved per call. */
  readonly settings: { get<T>(code: string, salesChannelId: string | null, schema: z.ZodType<T>): Promise<T> };
  /** `salesChannelResolutionPort.listAll`, resolved per call: the channels a shared pool is looked for in. */
  readonly channels: { listAll(): Promise<ReadonlyArray<{ readonly id: string }>> };
  /** Whether the shop has stated who sends from the channel, without which nobody can agree to an e-mail. */
  readonly consentSenderStated: (salesChannelId: string) => Promise<boolean>;
  /** Where a stored value that cannot be read is reported. */
  readonly log?: { warn(context: Record<string, unknown>, message: string): void };
}

/** A channel id that names a channel, or a refusal before any read (Principle XII). */
function assertChannel(channelId: string | null | undefined): asserts channelId is string {
  if (typeof channelId !== 'string' || channelId === '') {
    throw new Error('product_reviews: a review read or write needs the resolved request channel, and none was given.');
  }
}

export function clampPageSize(value: number): number {
  return Math.min(PAGE_SIZE_MAX, Math.max(PAGE_SIZE_MIN, Math.trunc(value)));
}

/** The language a page shows reviews in, as a primary subtag; null shows every language. */
export function languageFilterOf(display: ProductReviewLanguageDisplay, pageLanguage: string): string | null {
  return display === 'page_language' ? primaryLanguage(pageLanguage) : null;
}

export class ReviewScope {
  constructor(private readonly deps: ReviewScopeDeps) {}

  async channelSettings(channelId: string): Promise<ChannelReviewSettings> {
    assertChannel(channelId);
    const get = <T>(code: string, schema: z.ZodType<T>): Promise<T> => this.deps.settings.get(code, channelId, schema);
    const [offered, submissionPolicy, moderationMode, pool, languageDisplay, pageSize, listingStars, statement] = await Promise.all([
      get(CODES.CHANNEL_ENABLED, z.boolean()),
      get(CODES.SUBMISSION_POLICY, productReviewSubmissionPolicySchema),
      get(CODES.MODERATION_MODE, productReviewModerationModeSchema),
      get(CODES.CHANNEL_POOL, productReviewChannelPoolSchema),
      get(CODES.LANGUAGE_DISPLAY, productReviewLanguageDisplaySchema),
      get(CODES.PAGE_SIZE, z.number()),
      get(CODES.LISTING_STARS, z.boolean()),
      // Read as anything and checked here: an invalid stored value shows the built-in statement.
      get(CODES.VERIFICATION_STATEMENT, z.unknown()),
    ]);
    const log = this.deps.log;
    return {
      offered,
      submissionPolicy,
      moderationMode,
      pool,
      languageDisplay,
      pageSize: clampPageSize(pageSize),
      listingStars,
      verificationStatement: readVerificationStatement(statement, log && { warn: (context, message) => log.warn(context, message), channelId }),
    };
  }

  /** Whether lists of products on the channel show ratings: asked at every listing, so nothing else is read. */
  async listingStarsShown(channelId: string): Promise<boolean> {
    assertChannel(channelId);
    const [offered, listingStars] = await Promise.all([
      this.deps.settings.get(CODES.CHANNEL_ENABLED, channelId, z.boolean()),
      this.deps.settings.get(CODES.LISTING_STARS, channelId, z.boolean()),
    ]);
    return offered && listingStars;
  }

  /** The channels whose reviews a read on `channelId` shows: never empty, always holding `channelId`. */
  async poolOf(channelId: string): Promise<string[]> {
    assertChannel(channelId);
    const own = await this.deps.settings.get(CODES.CHANNEL_POOL, channelId, productReviewChannelPoolSchema);
    if (own === 'own') return [channelId];
    const others = (await this.deps.channels.listAll()).map((channel) => channel.id).filter((id) => id !== channelId);
    const sharing = await Promise.all(
      others.map(async (id) => ((await this.deps.settings.get(CODES.CHANNEL_POOL, id, productReviewChannelPoolSchema)) === 'shared' ? id : null)),
    );
    return [channelId, ...sharing.filter((id): id is string => id !== null)];
  }

  /**
   * Whether the channel asks customers who agreed to review their orders by e-mail (FR-060): it is switched
   * on, and the shop has stated who sends from the channel and where its privacy policy is.
   */
  async requestsOffered(channelId: string): Promise<boolean> {
    return (await this.requestsSwitchedOn(channelId)) && (await this.deps.consentSenderStated(channelId));
  }

  /** The switch alone. A channel that collects no reviews asks for none, whatever the switch says. */
  async requestsSwitchedOn(channelId: string): Promise<boolean> {
    assertChannel(channelId);
    const [collected, requests] = await Promise.all([
      this.deps.settings.get(CODES.CHANNEL_ENABLED, channelId, z.boolean()),
      this.deps.settings.get(CODES.REQUESTS_ENABLED, channelId, z.boolean()),
    ]);
    return collected && requests;
  }

  /** Each channel's submission policy, for the statement of a pool (FR-090). */
  async submissionPolicies(channelIds: readonly string[]): Promise<ProductReviewSubmissionPolicy[]> {
    for (const id of channelIds) assertChannel(id);
    return Promise.all(channelIds.map((id) => this.deps.settings.get(CODES.SUBMISSION_POLICY, id, productReviewSubmissionPolicySchema)));
  }

  /** The platform-wide blocked terms (research R-6). */
  async blockedTerms(): Promise<string[]> {
    return this.deps.settings.get(CODES.BLOCKED_TERMS, null, z.array(z.string()));
  }
}
