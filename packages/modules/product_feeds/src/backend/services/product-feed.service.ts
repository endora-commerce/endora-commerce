import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_FEED_ERROR_CODES,
  type CreateProductFeedRequest,
  type DuplicateProductFeedRequest,
  type LanguageReadPort,
  type PinnedPriceBookPublishability,
  type PinnedPriceBookUnpublishableReason,
  type PriceListReadPort,
  type ProductFeedPriceBookOption,
  type UpdateProductFeedRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { FeedArtefact } from '../entities/feed-artefact.entity.js';
import { FeedRun } from '../entities/feed-run.entity.js';
import { FeedTemplate } from '../entities/feed-template.entity.js';
import { FeedTemplateField } from '../entities/feed-template-field.entity.js';
import { ProductFeed } from '../entities/product-feed.entity.js';
import {
  storedSelectionOf,
  type ProductFeedSelectionWriteGuard,
  type StoredFeedSelection,
} from '../product-visibility-refusal.js';
import { cronExpressionProblem, isValidTimezone } from './cron-expression.js';
import { assertSelectionRuleValues } from './rule-values-refusal.js';
import { scheduleInvalidError } from './schedule-refusal.js';
import { decryptFeedToken } from './token-secret-codec.js';
import {
  makeCreateFeedCommand,
  makeDeleteFeedCommand,
  makeDuplicateFeedCommand,
  makeRevokeTokenCommand,
  makeRotateTokenCommand,
  makeStartRunCommand,
  makeUpdateFeedCommand,
  type CreatedFeed,
  type FeedWriteValues,
  type RotatedToken,
} from '../commands/product-feed.commands.js';

/**
 * Feed CRUD — feature 067 / FR-019, FR-021–FR-023, FR-059.
 *
 * Every write goes through `CommandBus.run` (Principle XIII), so this service
 * validates and orchestrates but never writes directly and never calls the
 * audit writer.
 *
 * The validation here is the whole reason the surface exists: a feed's bindings
 * are checked against **live data** — an active language, a currency the
 * channel actually carries, a template that exists — rather than a static enum,
 * because the failure mode of getting this wrong is a provider ingesting
 * wrong-currency prices for a week before anyone notices.
 */

export interface ProductFeedServiceDeps {
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  /** Absolute origin the public feed URL is built on; empty ⇒ a path-only URL. */
  publicBaseUrl: string;
  /**
   * `SETTINGS_SECRET_ENCRYPTION_KEY`, so a newly issued token can be stored
   * recoverably and its link shown again. Undefined on a deployment that has
   * not provisioned the key — tokens still issue, their link is just shown
   * once and masked afterwards.
   */
  tokenEncryptionKey?: string | undefined;
  /**
   * The keys of `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`: a token stored under
   * one of them still reads after the key has been changed.
   */
  previousTokenEncryptionKeys?: readonly string[] | undefined;
  /**
   * Feature 075, Phase C — the two rows feed validation checks and neither of
   * which this module owns. They were `em.findOne(Language, …)` and
   * `em.findOne(PriceList, …)`, which answered out of tables deactivation does
   * not drop: a feed could be saved against a language or a price list the
   * platform was no longer serving. Both owners are binding `dependencies` of
   * this manifest, so the check fails closed rather than skipping.
   */
  languages: LanguageReadPort;
  priceLists: PriceListReadPort;
  /**
   * Feature 160 (FR-029, owner ruling 2026-10-23) — whether the price book a
   * feed is pinned to publishes prices now, through `price_lists`'
   * `pricingService` port (a binding dependency, so it fails closed like the
   * two reads above). The admin row shows the reason it does not.
   */
  pinnedPriceBookPublishability: (input: {
    priceListId: string;
    currencyCode: string;
    salesChannelId: string;
  }) => Promise<PinnedPriceBookPublishability>;
}

/** Thrown as `400 VALIDATION_FAILED`, naming the offending field (contract §2). */
function fieldError(field: string, message: string): HttpError {
  return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `${field}: ${message}`, {
    field,
  });
}

/**
 * Thrown as `400 PRODUCT_FEED_SLUG_TAKEN` (issue #631): the slug is well-formed
 * and another feed holds it. `details.field` stays, so the form can place the
 * sentence under the slug.
 */
function slugTaken(slug: string): HttpError {
  return new HttpError(400, ERROR_CODES.PRODUCT_FEED_SLUG_TAKEN, 'slug: is already used by another feed', {
    field: 'slug',
    slug,
  });
}

export class ProductFeedService {
  constructor(private readonly deps: ProductFeedServiceDeps) {}

  /** The absolute public URL of a feed. `feed` is accepted so an overlay can
   *  build a per-channel origin without changing every call site. */
  publicUrlFor(_feed: ProductFeed, token: string): string {
    const base = this.deps.publicBaseUrl.replace(/\/+$/, '');
    return `${base}/api/v1/public/product-feeds/${token}`;
  }

  /**
   * The feed's plaintext token, or null when it is not recoverable.
   *
   * Only ever called while building the admin DTO — never on the public
   * request path, which compares hashes and must not depend on an encryption
   * key being present.
   */
  revealTokenFor(feed: ProductFeed): string | null {
    if (feed.tokenHash == null || feed.tokenRevokedAt != null) return null;
    return decryptFeedToken(
      feed.tokenSecret,
      { feedId: feed.id },
      this.deps.tokenEncryptionKey,
      this.deps.previousTokenEncryptionKeys ?? [],
    );
  }

  async getOrFail(feedId: string): Promise<ProductFeed> {
    if (!isUuidShape(feedId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Product feed not found.');
    const feed = await this.deps.emFactory().findOne(ProductFeed, { id: feedId });
    if (!feed) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Product feed not found.');
    return feed;
  }

  /**
   * Spec 202 D32 (FR-110) — the feed's stored selection fields, for the selection refusal to compare
   * a `PATCH` body with; `null` for a malformed id or a feed that does not exist (the route answers
   * those as today). One read of `product_feeds`; a failure is not caught.
   */
  async findSelection(feedId: string): Promise<StoredFeedSelection | null> {
    if (!isUuidShape(feedId)) return null;
    const feed = await this.deps.emFactory().findOne(ProductFeed, { id: feedId });
    if (!feed) return null;
    return storedSelectionOf(feed);
  }

  // -------------------------------------------------------------------------
  // Validation (contract admin-feeds.md §2)
  // -------------------------------------------------------------------------

  private async validateBindings(
    values: Partial<FeedWriteValues>,
    current?: ProductFeed,
  ): Promise<void> {
    const em = this.deps.emFactory();

    const templateId = values.feedTemplateId ?? current?.feedTemplateId;
    if (values.feedTemplateId !== undefined) {
      const template = await em.findOne(FeedTemplate, {
        id: values.feedTemplateId,
        deletedAt: null,
      });
      if (!template) throw fieldError('feedTemplateId', 'no such feed template');
    }
    if (!templateId) throw fieldError('feedTemplateId', 'is required');

    const channelId = values.salesChannelId ?? current?.salesChannelId;
    let channel: SalesChannel | null = null;
    if (values.salesChannelId !== undefined) {
      channel = await em.findOne(SalesChannel, { id: values.salesChannelId });
      if (!channel) throw fieldError('salesChannelId', 'no such sales channel');
    } else if (channelId) {
      channel = await em.findOne(SalesChannel, { id: channelId });
    }

    if (values.languageCode !== undefined) {
      const language = await this.deps.languages.findByCode(values.languageCode);
      // A code that names no language is validation; one that names a language
      // the installation has switched off is the installation's state refusing
      // a well-formed request (issue #631), and gets its own code.
      if (!language) throw fieldError('languageCode', 'no such language');
      if (!language.isActive) {
        throw new HttpError(
          400,
          ERROR_CODES.PRODUCT_FEED_LANGUAGE_INACTIVE,
          'languageCode: is not an active language on this installation',
          { field: 'languageCode', languageCode: values.languageCode },
        );
      }
    }

    const currencyCode = values.currencyCode ?? current?.currencyCode;
    if (values.currencyCode !== undefined && channel) {
      // The channel's currencies live as a JSONB array, so this is validated
      // rather than foreign-keyed (data-model §3).
      const currencies = channel.currencies ?? [];
      const allowed = currencies.length > 0 ? currencies : [channel.defaultCurrency];
      if (!allowed.includes(String(currencyCode))) {
        // `allowed` travels joined: only a scalar member of `details` fills a
        // `{placeholder}` in the sentence, so an array would be carried and
        // never shown (issue #631).
        throw new HttpError(
          400,
          ERROR_CODES.PRODUCT_FEED_CURRENCY_NOT_OFFERED,
          `currencyCode: is not offered by this sales channel (${allowed.join(', ')})`,
          {
            field: 'currencyCode',
            currencyCode: String(currencyCode),
            salesChannelId: channel.id,
            allowed: allowed.join(', '),
          },
        );
      }
    }

    if (values.priceListId) {
      const list = await this.deps.priceLists.findById(values.priceListId);
      if (!list) throw fieldError('priceListId', 'no such price list');
    }

    const presentation = values.pricePresentation ?? current?.pricePresentation ?? 'gross';
    const taxCountry =
      values.taxCountry !== undefined ? values.taxCountry : (current?.taxCountry ?? null);
    if (presentation === 'gross' && !taxCountry) {
      throw fieldError('taxCountry', 'is required when prices are gross');
    }

    const cron = values.scheduleCron !== undefined ? values.scheduleCron : (current?.scheduleCron ?? null);
    const tz =
      values.scheduleTimezone !== undefined
        ? values.scheduleTimezone
        : (current?.scheduleTimezone ?? null);
    if ((cron === null) !== (tz === null)) {
      throw fieldError('schedule', 'needs both a cron expression and a timezone, or neither');
    }
    // The write schema already refuses a schedule that can never run (issue
    // #3271); this is the same rule for a caller that reaches the service past
    // it. Refusing it is the difference between an operator seeing an error and
    // an operator seeing a saved schedule that silently never fires (FR-031).
    // An expression the feed already holds passes unchanged, so a feed saved
    // before a rule was added can still be edited.
    if (cron !== null && cron !== current?.scheduleCron) {
      const problem = cronExpressionProblem(cron);
      if (problem !== null) throw scheduleInvalidError(problem);
    }
    if (tz !== null && !isValidTimezone(tz)) {
      throw fieldError('schedule', 'names a timezone this installation does not know');
    }

    if (values.slug !== undefined) {
      const clash = await em.findOne(ProductFeed, { slug: values.slug });
      if (clash && clash.id !== current?.id) throw slugTaken(values.slug);
    }
  }

  // -------------------------------------------------------------------------
  // Writes — every one a Command
  // -------------------------------------------------------------------------

  async create(request: CreateProductFeedRequest): Promise<CreatedFeed> {
    const values = toWriteValues(request);
    assertSelectionRuleValues(values.selectionRule);
    await this.validateBindings(values);
    return this.deps.commandBus.run(
      makeCreateFeedCommand(values, this.deps.tokenEncryptionKey),
    );
  }

  /**
   * Spec 202 D32 (FR-110; maintainer ruling 2026-12-15) — `selectionWrite` is the acting
   * administrator's in-write guard, resolved by the route from its restriction read for this
   * request: present only for a restricted administrator, in which case the command re-checks the
   * selection fields of `request` against the row it loads under a row lock. Absent or `null`, the
   * update is today's (SC-003).
   */
  async update(
    feedId: string,
    request: UpdateProductFeedRequest,
    options: { selectionWrite?: ProductFeedSelectionWriteGuard | null } = {},
  ): Promise<ProductFeed> {
    const current = await this.getOrFail(feedId);
    const patch = toPartialWriteValues(request);
    if (patch.selectionRule !== undefined) assertSelectionRuleValues(patch.selectionRule, current.selectionRule);
    await this.validateBindings(patch, current);
    const selectionWrite = options.selectionWrite ?? null;
    return this.deps.commandBus.run(
      selectionWrite
        ? makeUpdateFeedCommand(feedId, patch, { guard: selectionWrite, sent: request })
        : makeUpdateFeedCommand(feedId, patch),
    );
  }

  async duplicate(
    feedId: string,
    request: DuplicateProductFeedRequest,
  ): Promise<CreatedFeed> {
    await this.getOrFail(feedId);
    const em = this.deps.emFactory();
    if (await em.findOne(ProductFeed, { slug: request.slug })) throw slugTaken(request.slug);
    return this.deps.commandBus.run(
      makeDuplicateFeedCommand(feedId, {
        name: request.name,
        slug: request.slug,
        ...(request.languageCode !== undefined ? { languageCode: request.languageCode } : {}),
        ...(request.currencyCode !== undefined ? { currencyCode: request.currencyCode } : {}),
      },
      this.deps.tokenEncryptionKey),
    );
  }

  async delete(feedId: string): Promise<{ tokenHash: string | null }> {
    await this.getOrFail(feedId);
    return this.deps.commandBus.run(makeDeleteFeedCommand(feedId));
  }

  async rotateToken(feedId: string): Promise<RotatedToken> {
    await this.getOrFail(feedId);
    return this.deps.commandBus.run(
      makeRotateTokenCommand(feedId, this.deps.tokenEncryptionKey),
    );
  }

  async revokeToken(
    feedId: string,
  ): Promise<{ feed: ProductFeed; previousTokenHash: string | null }> {
    await this.getOrFail(feedId);
    return this.deps.commandBus.run(makeRevokeTokenCommand(feedId));
  }

  /**
   * Creates the `queued` run row and returns it. The caller enqueues the job;
   * the work never runs inline (FR-032).
   *
   * Two refusals happen before anything is written: a disabled feed, and a
   * template with unbound fields (FR-016) — both are configuration problems the
   * operator must fix, not run failures they should discover later.
   */
  async startManualRun(feedId: string): Promise<FeedRun> {
    const feed = await this.getOrFail(feedId);
    if (!feed.enabled) {
      throw new HttpError(
        409,
        ERROR_CODES.PRODUCT_FEED_DISABLED,
        'This feed is disabled. Enable it before generating.',
        { reason: PRODUCT_FEED_ERROR_CODES.FEED_DISABLED },
      );
    }
    const unbound = await this.deps
      .emFactory()
      .find(FeedTemplateField, { feedTemplateId: feed.feedTemplateId, unbound: true });
    if (unbound.length > 0) {
      throw new HttpError(
        409,
        ERROR_CODES.PRODUCT_FEED_TEMPLATE_UNBOUND,
        `These template fields are not bound to anything: ${unbound
          .map((f) => f.outputName)
          .join(', ')}.`,
        {
          reason: PRODUCT_FEED_ERROR_CODES.UNBOUND_TEMPLATE_FIELDS,
          outputNames: unbound.map((f) => f.outputName),
        },
      );
    }
    return this.deps.commandBus.run(makeStartRunCommand(feedId));
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * The list row (FR-055) — everything the page shows, assembled from a bounded
   * number of batch reads rather than one query per row.
   */
  async listRows(limit: number): Promise<ProductFeedRow[]> {
    const em = this.deps.emFactory();
    const feeds = await em.find(
      ProductFeed,
      {},
      { orderBy: { createdAt: 'desc' }, limit },
    );
    return this.decorate(feeds);
  }

  async row(feedId: string): Promise<ProductFeedRow> {
    const feed = await this.getOrFail(feedId);
    const [row] = await this.decorate([feed]);
    return row!;
  }

  private async decorate(feeds: ProductFeed[]): Promise<ProductFeedRow[]> {
    if (feeds.length === 0) return [];
    const em = this.deps.emFactory();
    const templates = await em.find(FeedTemplate, {
      id: { $in: [...new Set(feeds.map((f) => f.feedTemplateId))] },
    });
    const channels = await em.find(SalesChannel, {
      id: { $in: [...new Set(feeds.map((f) => f.salesChannelId))] },
    });
    const runIds = feeds.map((f) => f.lastRunId).filter((id): id is string => !!id);
    const runs = runIds.length ? await em.find(FeedRun, { id: { $in: runIds } }) : [];
    const artefactIds = feeds
      .map((f) => f.publishedArtefactId)
      .filter((id): id is string => !!id);
    const artefacts = artefactIds.length
      ? await em.find(FeedArtefact, { id: { $in: artefactIds } })
      : [];

    const templateById = new Map(templates.map((t) => [t.id, t]));
    const channelById = new Map(channels.map((c) => [c.id, c]));
    const runById = new Map(runs.map((r) => [r.id, r]));
    const artefactById = new Map(artefacts.map((a) => [a.id, a]));
    const pinnedWarning = new Map<string, PinnedPriceBookUnpublishableReason>();
    for (const feed of feeds) {
      if (!feed.priceListId) continue;
      const answer = await this.deps.pinnedPriceBookPublishability({
        priceListId: feed.priceListId,
        currencyCode: feed.currencyCode,
        salesChannelId: feed.salesChannelId,
      });
      if (!answer.publishable) pinnedWarning.set(feed.id, answer.reason);
    }

    return feeds.map((feed) => {
      const lastRun = feed.lastRunId ? runById.get(feed.lastRunId) : undefined;
      const artefact = feed.publishedArtefactId
        ? artefactById.get(feed.publishedArtefactId)
        : undefined;
      return {
        feed,
        templateName: templateById.get(feed.feedTemplateId)?.name ?? '',
        channelCode: channelById.get(feed.salesChannelId)?.code ?? '',
        lastRun: lastRun ?? null,
        publishedArtefact: artefact ?? null,
        pinnedPriceBookWarning: pinnedWarning.get(feed.id) ?? null,
      };
    });
  }

  /**
   * Issue #414 — the price books a feed's settings offer to pin it to: every
   * book in the feed's currency (a book in another one never prices it), plus
   * the book the feed is pinned to whatever its currency, so the picker can
   * show the current pin. Each carries why it would publish no prices for this
   * feed now, from the same `namedListPublishability` a run and the feed row
   * ask (feature 160 FR-029, owner ruling 2026-10-23). In `listAll`'s order:
   * priority desc, then name.
   */
  async priceBookOptions(feedId: string): Promise<ProductFeedPriceBookOption[]> {
    const feed = await this.getOrFail(feedId);
    const currency = feed.currencyCode.toUpperCase();
    const books = (await this.deps.priceLists.listAll()).filter(
      (book) => book.currencyCode.trim().toUpperCase() === currency || book.id === feed.priceListId,
    );
    const options: ProductFeedPriceBookOption[] = [];
    for (const book of books) {
      const answer = await this.deps.pinnedPriceBookPublishability({
        priceListId: book.id,
        currencyCode: feed.currencyCode,
        salesChannelId: feed.salesChannelId,
      });
      options.push({
        id: book.id,
        name: book.name,
        isBase: book.isSystem,
        unpublishableReason: answer.publishable ? null : answer.reason,
      });
    }
    return options;
  }
}

export interface ProductFeedRow {
  feed: ProductFeed;
  templateName: string;
  channelCode: string;
  lastRun: FeedRun | null;
  publishedArtefact: FeedArtefact | null;
  /** Why the pinned price book publishes no prices now; `null` when unpinned or publishing. */
  pinnedPriceBookWarning: PinnedPriceBookUnpublishableReason | null;
}

function toWriteValues(request: CreateProductFeedRequest): FeedWriteValues {
  return {
    name: request.name,
    slug: request.slug,
    feedTemplateId: request.feedTemplateId,
    salesChannelId: request.salesChannelId,
    languageCode: request.languageCode,
    currencyCode: request.currencyCode.toUpperCase(),
    priceListId: request.priceListId ?? null,
    pricePresentation: request.pricePresentation,
    taxCountry: request.taxCountry ? request.taxCountry.toUpperCase() : null,
    selectionRule: request.selectionRule,
    scheduleCron: request.schedule?.cron ?? null,
    scheduleTimezone: request.schedule?.timezone ?? null,
    enabled: request.enabled,
    earlyRunOnChange: request.earlyRunOnChange,
  };
}

function toPartialWriteValues(request: UpdateProductFeedRequest): Partial<FeedWriteValues> {
  const patch: Partial<FeedWriteValues> = {};
  if (request.name !== undefined) patch.name = request.name;
  if (request.slug !== undefined) patch.slug = request.slug;
  if (request.feedTemplateId !== undefined) patch.feedTemplateId = request.feedTemplateId;
  if (request.salesChannelId !== undefined) patch.salesChannelId = request.salesChannelId;
  if (request.languageCode !== undefined) patch.languageCode = request.languageCode;
  if (request.currencyCode !== undefined) patch.currencyCode = request.currencyCode.toUpperCase();
  if (request.priceListId !== undefined) patch.priceListId = request.priceListId ?? null;
  if (request.pricePresentation !== undefined) patch.pricePresentation = request.pricePresentation;
  if (request.taxCountry !== undefined) {
    patch.taxCountry = request.taxCountry ? request.taxCountry.toUpperCase() : null;
  }
  if (request.selectionRule !== undefined) patch.selectionRule = request.selectionRule;
  if (request.enabled !== undefined) patch.enabled = request.enabled;
  if (request.earlyRunOnChange !== undefined) patch.earlyRunOnChange = request.earlyRunOnChange;
  if (request.schedule !== undefined) {
    patch.scheduleCron = request.schedule?.cron ?? null;
    patch.scheduleTimezone = request.schedule?.timezone ?? null;
  }
  return patch;
}
