import type { EntityManager } from '@mikro-orm/postgresql';
import type { EventBase } from '@endora-commerce/platform/events';
import type { SearchIndexer, SearchIndexWriteGuard } from './search-indexer.js';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { categoryDeletedEventSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { SEARCH_SETTING_CODES } from '../../manifest.js';
import {
  resolveEmbedderConfig,
  type CredentialResolvePort,
} from './embedder-config-resolver.js';
import { createInlineSearchIndexSync, type SearchIndexSync } from './search-index-sync.js';
import { describeSearchError } from './search-error-detail.js';

/**
 * SearchEventSubscriber (T067 — incremental upsert path).
 *
 * The handlers that keep the per-channel Meilisearch indexes in sync with
 * Postgres, so a catalog mutation costs an incremental upsert rather than an
 * offline reindex. **The class no longer subscribes to anything** — the
 * registrations live in this module's `backend.ts`, where `ctx.subscribe` wraps
 * each one in `subscribeForModule` and the module's effective state decides
 * whether the handler runs (issue #107). What used to happen here was a bare
 * `eventBus.on`, so a deployment with `search` switched off went on rewriting
 * Meilisearch documents on every product write.
 *
 * The events `backend.ts` maps onto these methods. **Every per-product one
 * marks** the product for `search`'s index-sync drain (spec 202, research
 * R-22; owner decision Q-S2) — one writer to the index, so the last state read
 * is the last state written — and returns; with no queue connection the mark
 * is the write itself (`search-index-sync.ts`, inline mode):
 *
 *   - `product.created.v1`, `product.updated.v1`, `product.archived.v1`,
 *     `product.deleted.v1` → mark the product
 *   - `sales_channels.membership_changed` (a product's) → mark the product
 *      with the channel (issue #240: a created product is bound to the default
 *      channel after `product.created.v1`, so that event alone met it with no
 *      channel; the channel is what the post-sync announcement names)
 *   - `category.updated.v1` → mark the category subtree's products (feature
 *      068: the category's slug and activation state are projected onto every
 *      product document under it, so a rename or a deactivation has to reach
 *      the index)
 *   - `category.deleted.v1` → mark the category subtree's products (issue
 *      #1971: the same projection drops a deleted category's slug), and on
 *      each channel the category was assigned to compare the channel's
 *      category scope as a category joining or leaving it does (issue #2680:
 *      an assignment of a deleted category does not count)
 *   - `searchReindexPort.reindexProducts` (an organisation merge) → mark
 *   - `attribute.updated.v1` → refreshAttributeSettings (index settings, not
 *      per-product: unchanged)
 *
 * Feature 006 / T027 also attaches the LLM-augmented-search reactor:
 *
 *   - `settings.value_changed` (settingCode = `search.llm.enabled`)
 *      → attach or detach a Meilisearch embedder per affected channel,
 *        depending on the new boolean value. When `enabled=true` and any
 *        of the embedder.* config values are empty, the handler logs and
 *        no-ops — the toggle's pre-write validator (LlmToggleService) is
 *        the user-visible refusal path; this handler is the
 *        belt-and-braces guard for direct generic-Settings writes.
 *
 * Handlers swallow their own errors so a transient Meilisearch or Redis outage
 * doesn't break the catalog write path, and log them in full. The reserved-fallback in the read
 * path (catalog/routes.public.ts) keeps search functional even with a
 * stale index until the next offline `search:reindex`.
 */

interface CatalogEvents extends Record<string, EventBase> {
  'product.created.v1': EventBase & { productId: string; sku: string };
  'product.updated.v1': EventBase & { productId: string; changedFields: string[] };
  'product.archived.v1': EventBase & { productId: string };
  'product.deleted.v1': EventBase & { productId: string };
  'attribute.updated.v1': EventBase & {
    key: string;
    isSearchable: boolean;
    isFilterable: boolean;
  };
  'category.updated.v1': EventBase & { categoryId: string };
  'category.deleted.v1': EventBase & { categoryId: string };
  'settings.value_changed': EventBase & {
    settingCode: string;
    salesChannelIds: string[];
    /**
     * Set when the platform-wide global override (settings.global_value)
     * changed (feature 042). Channels without a per-channel override
     * resolve from the global; this flag tells the reactor to re-evaluate
     * every in-scope channel, not only the codes listed in `salesChannelIds`.
     */
    globalValueUpdated?: boolean;
    valueType: string;
  };
}

/**
 * Spec 216 (FR-047; OQ-7 ruled B on 2026-12-23) — whether a `product.updated.v1` names SEO values
 * only: every changed field is `seo` (what every product SEO write names) or `seo:<field>` (each SEO
 * field it changed). `search` indexes no SEO value, so such an event needs no re-index. No
 * `changedFields`, or an empty list, is not SEO-only: it re-indexes as it always has.
 */
export function isSeoOnlyProductChange(changedFields: readonly string[] | undefined): boolean {
  if (changedFields === undefined || changedFields.length === 0) return false;
  return changedFields.every((field) => field === 'seo' || field.startsWith('seo:'));
}

/** The `settings.value_changed` payload this module reacts to. */
export type SettingChangedPayload = CatalogEvents['settings.value_changed'];

export interface SearchEventSubscriberDeps {
  emFactory: () => EntityManager;
  indexer: SearchIndexer;
  /**
   * Where a per-product update goes: marked for the drain, or written at once
   * where the composition has no queue connection (spec 202, R-22). The module
   * always passes the registration `searchIndexSync`. Absent — a test wiring
   * a subscriber of its own over its own indexer — it is the inline mode over
   * `indexer`, the behaviour before R-22.
   */
  indexSync?: Pick<SearchIndexSync, 'mark'> &
    Partial<Pick<SearchIndexSync, 'exclusive' | 'markSettingsDirty' | 'categoryScope' | 'recordCategoryScope'>>;
  /**
   * Universal-getter for Settings — required when the LLM-toggle reactor
   * is enabled (feature 006). When undefined, the `settings.value_changed`
   * handler is not attached; foundation tests that don't have settings
   * wired stay green.
   */
  settingsService?: SettingsReadPort;
  /**
   * Feature 058 — resolves `search.llm.embedder_credentials` into the embedder
   * config, falling back per field to the legacy embedder settings. Optional.
   */
  credentials?: CredentialResolvePort;
  /**
   * Logger hook for failures. Defaults to one JSON line on the console so
   * production logs still surface them; tests pass a vi.fn() to assert.
   * `context` is set when what failed is a **mark** — the index update for
   * those ids is lost until they change again or a full reindex runs.
   */
  onError?: (err: unknown, eventName: string, context?: SearchMarkFailure | SearchSettingsDeferred) => void;
}

/**
 * A mark that failed (Redis down, review checkpoint 4): an alertable flag, the ids the index will
 * not hear about, and the membership change's channel when there was one.
 */
/**
 * An attribute's index-settings rewrite found the index-sync lease busy (or lost it) and was
 * deferred to the next drain pass (re-review W5) — durable, so a `warn`, not an error.
 */
export interface SearchSettingsDeferred {
  readonly searchIndexSettingsDeferred: true;
}

export interface SearchMarkFailure {
  readonly searchIndexMarkFailed: true;
  readonly productIds: readonly string[];
  readonly channelId?: string;
}

const booleanSchema = z.boolean();

/**
 * Issue #2680 — the signal on which the category channel changes of a commit are handled together
 * ({@link SearchEventSubscriber.handleCollectedCategoryChanges}). The bus dispatches a commit's events
 * one after another, awaiting each subscriber, so neither a tick nor a timer spans a bulk import; but
 * every event of the commit is queued before the first is dispatched, and one emitted meanwhile is
 * queued behind them, so the signal finds the whole commit collected. Internal to `search`: nothing
 * else may subscribe to it.
 */
export const SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT = 'search.category_changes_collected.v1';

/**
 * How long `attribute.updated.v1` waits for a running index-sync pass before giving up on the
 * settings rewrite (logged); the next full reindex sweep writes every setting again, and a
 * `searchable` flip also queues catalog's `search_reindex` operation. Short, because the event is
 * dispatched after the attribute write commits and its subscribers are awaited on that path: a
 * drain pass catching up must not hold an attribute save open for minutes.
 */
export const SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS = 10_000;

export class SearchEventSubscriber {
  private readonly indexSync: Pick<SearchIndexSync, 'mark'> &
    Partial<Pick<SearchIndexSync, 'exclusive' | 'markSettingsDirty' | 'categoryScope' | 'recordCategoryScope'>>;

  constructor(private readonly deps: SearchEventSubscriberDeps) {
    this.indexSync =
      deps.indexSync ??
      createInlineSearchIndexSync({ sync: (ids) => deps.indexer.syncProducts(deps.emFactory(), ids) });
  }

  private get log(): NonNullable<SearchEventSubscriberDeps['onError']> {
    return this.deps.onError ?? defaultLogger;
  }

  /** `product.created.v1` / `product.updated.v1`. */
  async onProductUpserted(productId: string, eventName: string): Promise<void> {
    await this.markProducts([productId], eventName);
  }

  /**
   * `product.updated.v1` — marks the product, unless the write changed only SEO values
   * ({@link isSeoOnlyProductChange}): no index document holds one, so the re-index would be waste.
   */
  async onProductUpdated(payload: { productId: string; changedFields?: readonly string[] }): Promise<void> {
    if (isSeoOnlyProductChange(payload.changedFields)) return;
    await this.onProductUpserted(payload.productId, 'product.updated.v1');
  }

  /**
   * Mark products for the index — what `searchReindexPort.reindexProducts`
   * calls after a write that announces no per-product event (an organisation
   * merge). Best-effort, as every handler here: a failure is logged in full.
   */
  async markProducts(productIds: readonly string[], reason: string): Promise<void> {
    if (productIds.length === 0) return;
    await this.mark(productIds, reason);
  }

  /** One mark; a failure is reported as a failed mark, with the ids it lost. */
  private async mark(productIds: readonly string[], eventName: string, channelId?: string): Promise<void> {
    try {
      if (channelId !== undefined) await this.indexSync.mark(productIds, { channelId });
      else await this.indexSync.mark(productIds);
    } catch (err) {
      this.log(err, eventName, {
        searchIndexMarkFailed: true,
        productIds: [...productIds],
        ...(channelId !== undefined ? { channelId } : {}),
      });
    }
  }

  /**
   * `sales_channels.membership_changed` — issue #240.
   *
   * Which indexes hold a product is decided by its channel memberships, so a
   * change to them is a reason to reindex. It is also the event that indexes a
   * product at all on creation: `catalog` binds a new product to the default
   * channel only after its create Command has dispatched `product.created.v1`,
   * outside that Command, so the created event meets a product with no channel
   * and the binding is the first moment one exists.
   *
   * The drain reconciles every channel index against the memberships it reads
   * — adding where the product is a member, removing where it is not — so an
   * `add` and a `remove` take the same mark. The channel is recorded with it,
   * after the id, for `search.index.products_synced` (R-22 item 8). A category's
   * change re-projects products (issue #2680, below); every other member type
   * (CMS pages, blog posts, …) is not in this index and is ignored.
   */
  async onSalesChannelMembershipChanged(payload: {
    channelId: string;
    entityType: string;
    entityId: string;
    op: 'add' | 'remove';
  }): Promise<void> {
    if (payload.entityType === 'category') {
      await this.onCategoryChannelChanged(payload.entityId, payload.channelId);
      return;
    }
    if (payload.entityType !== 'product') return;
    await this.mark([payload.entityId], 'sales_channels.membership_changed', payload.channelId);
  }

  /**
   * Issue #2680 — a document's categories are the ones its channel shows, so a category joining or
   * leaving a channel re-projects products on it: the category's subtree, whose documents name it,
   * or **every** product of the channel when its category scope changed — it went from no category
   * assignment to some, or from some to none, which changes the rule for every category.
   *
   * The scope change is told from the state recorded for the channel's documents
   * (`indexSync.categoryScope`), never from a count read now: several categories joining or leaving
   * at once (`addManyToChannel`, an import) all read the final count, so no event of the batch
   * would see the first or last one (#2878 review). A state not known, or a sync that keeps none,
   * re-projects the whole channel. The new state is recorded only once the marks are stored, so a
   * failed mark leaves the old one and the next change does the work again.
   */
  private async onCategoryChannelChanged(categoryId: string, channelId: string): Promise<void> {
    this.collectCategoryChannelChange(channelId, [categoryId], 'sales_channels.membership_changed');
    await this.handleCollectedCategoryChanges();
  }

  /**
   * Take in a category's channel change without handling it — what the module's subscription of
   * `sales_channels.membership_changed` does, so that a commit announcing many (a bulk import, an
   * assignment of many categories) is handled once per channel by
   * {@link handleCollectedCategoryChanges}, on the signal the module queues behind the commit's events
   * (`SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT`). Answers `true` when nothing was collected before,
   * that is when the caller must queue that signal.
   */
  collectCategoryChannelChange(channelId: string, categoryIds: readonly string[], eventName: string): boolean {
    const first = this.collectedCategoryChanges.size === 0;
    const entry = this.collectedCategoryChanges.get(channelId);
    if (entry) for (const id of categoryIds) entry.categoryIds.add(id);
    else this.collectedCategoryChanges.set(channelId, { categoryIds: new Set(categoryIds), eventName });
    return first;
  }

  /** The variant of {@link collectCategoryChannelChange} for a membership event's payload; `false` for any other member type. */
  collectCategoryMembershipChange(payload: { channelId?: unknown; entityType?: unknown; entityId?: unknown }): boolean {
    if (payload.entityType !== 'category' || typeof payload.channelId !== 'string' || typeof payload.entityId !== 'string') {
      return false;
    }
    return this.collectCategoryChannelChange(payload.channelId, [payload.entityId], 'sales_channels.membership_changed');
  }

  /**
   * Handle every category change collected so far, one channel at a time; resolves once every change
   * collected before the call is handled. Passes run one after another.
   */
  handleCollectedCategoryChanges(): Promise<void> {
    this.lastCategoryPass = this.lastCategoryPass.catch(() => undefined).then(async () => {
      const collected = this.collectedCategoryChanges;
      this.collectedCategoryChanges = new Map();
      const updated = [...this.collectedCategoryUpdates];
      this.collectedCategoryUpdates.clear();
      if (updated.length > 0) await this.onCategoriesUpdated(updated);
      for (const [channelId, { categoryIds, eventName }] of collected) {
        await this.reprojectCategoriesOnChannel([...categoryIds], channelId, eventName);
      }
    });
    return this.lastCategoryPass;
  }

  /**
   * Take in a `category.updated.v1` without handling it (issue #3312): a categories import
   * announces one per category it changed, and {@link handleCollectedCategoryChanges} marks the
   * products of all of them in one read. A payload that names no category is skipped: it would
   * fail the read for all of them. Returns whether it was taken in.
   */
  collectCategoryUpdate(payload: unknown): boolean {
    const categoryId = (payload as { categoryId?: unknown } | null)?.categoryId;
    if (typeof categoryId !== 'string' || categoryId === '') return false;
    this.collectedCategoryUpdates.add(categoryId);
    return true;
  }

  private collectedCategoryChanges = new Map<string, { categoryIds: Set<string>; eventName: string }>();
  private readonly collectedCategoryUpdates = new Set<string>();
  private lastCategoryPass: Promise<void> = Promise.resolve();

  /**
   * The per-channel step of {@link onCategoryChannelChanged}, shared with {@link onCategoryDeleted}:
   * compare the channel's recorded category scope with the one now, re-project the whole channel
   * when it flipped and the categories' subtrees, in one read, when it did not, and record the new
   * scope only once the marks are stored.
   */
  private async reprojectCategoriesOnChannel(categoryIds: readonly string[], channelId: string, eventName: string): Promise<void> {
    let productIds: string[];
    let restricted: boolean;
    try {
      restricted = await this.deps.indexer.channelHasCategoryAssignments(channelId);
      const recorded = await this.indexSync.categoryScope?.(channelId);
      productIds =
        recorded !== restricted
          ? await this.deps.indexer.channelProductIds(channelId)
          : categoryIds.length === 1
            ? await this.deps.indexer.categorySubtreeProductIds(categoryIds[0]!)
            : await this.deps.indexer.categoriesSubtreeProductIds(categoryIds);
    } catch (err) {
      this.log(err, eventName);
      return;
    }
    if (productIds.length > 0) {
      try {
        await this.indexSync.mark(productIds, { channelId });
      } catch (err) {
        this.log(err, eventName, { searchIndexMarkFailed: true, productIds: [...productIds], channelId });
        return;
      }
    }
    try {
      await this.indexSync.recordCategoryScope?.(channelId, restricted);
    } catch (err) {
      // The marks are stored; an unrecorded state only makes the next change re-project the channel.
      this.log(err, eventName);
    }
  }

  /**
   * `product.archived.v1` / `product.deleted.v1` — a mark like any other: the
   * drain deletes the document wherever the product is no longer publishable.
   */
  async onProductRemoved(productId: string, eventName: string): Promise<void> {
    await this.markProducts([productId], eventName);
  }

  /**
   * `category.updated.v1` — feature 068: a category's slug and activation state
   * are projected onto every product document beneath it, so the subtree's
   * products are marked; for several categories, in one read and one mark.
   */
  async onCategoriesUpdated(categoryIds: readonly string[]): Promise<void> {
    let productIds: string[];
    try {
      productIds =
        categoryIds.length === 1
          ? await this.deps.indexer.categorySubtreeProductIds(categoryIds[0]!)
          : await this.deps.indexer.categoriesSubtreeProductIds(categoryIds);
    } catch (err) {
      this.log(err, 'category.updated.v1');
      return;
    }
    if (productIds.length > 0) await this.mark(productIds, 'category.updated.v1');
  }

  /**
   * `category.deleted.v1` as it arrives on the bus — issue #2428: a payload
   * that fails the contract's schema is logged under the event name with its
   * parse issues, like any other failure here, rather than dropped unseen.
   */
  async onCategoryDeletedEvent(payload: unknown): Promise<void> {
    const parsed = categoryDeletedEventSchema.safeParse(payload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
      this.log(new Error(`malformed payload: ${issues.join('; ')}`), 'category.deleted.v1');
      return;
    }
    await this.onCategoryDeleted(parsed.data.categoryId);
  }

  /**
   * `category.deleted.v1` — issue #1971: the products assigned to a deleted
   * category still carry its slug in their documents until they are
   * re-projected. The structural subtree walk still finds them, and the
   * projection no longer includes a soft-deleted category. Marked like
   * `category.updated.v1` (spec 202, R-22).
   *
   * Issue #2680 (ruling on PR #2921) — an assignment of a deleted
   * category does not count, so deleting a channel's last assigned category
   * makes that channel show every category. The category's channel rows stay,
   * so its channels are listed and each takes the same step as a category
   * leaving it: the whole channel re-projected when its scope flipped.
   */
  async onCategoryDeleted(categoryId: string): Promise<void> {
    const eventName = 'category.deleted.v1';
    let productIds: string[];
    try {
      productIds = await this.deps.indexer.categorySubtreeProductIds(categoryId);
    } catch (err) {
      this.log(err, eventName);
      return;
    }
    if (productIds.length > 0) await this.mark(productIds, eventName);

    let channelIds: string[];
    try {
      channelIds = await this.deps.indexer.categoryChannelIds(categoryId);
    } catch (err) {
      this.log(err, eventName);
      return;
    }
    for (const channelId of channelIds) this.collectCategoryChannelChange(channelId, [categoryId], eventName);
    await this.handleCollectedCategoryChanges();
  }

  /**
   * `attribute.updated.v1` — the index settings rewritten under the index-sync lease (spec 202,
   * review checkpoint 4, W3), as a full reindex is.
   */
  async onAttributeUpdated(): Promise<void> {
    const refresh = (guard?: SearchIndexWriteGuard): Promise<string[]> =>
      this.deps.indexer.refreshAttributeSettings(this.deps.emFactory(), guard);
    try {
      if (this.indexSync.exclusive !== undefined) {
        await this.indexSync.exclusive('search: attribute settings refresh', refresh, {
          waitMs: SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS,
        });
      } else {
        await refresh();
      }
    } catch (err) {
      const deferrable = err instanceof Error && (err.name === 'SearchIndexBusy' || err.name === 'SearchIndexLeaseLost');
      if (deferrable && this.indexSync.markSettingsDirty !== undefined) {
        // Durable (re-review W5): the next drain pass rewrites the settings under its lease.
        try {
          await this.indexSync.markSettingsDirty();
          this.log(err, 'attribute.updated.v1', { searchIndexSettingsDeferred: true });
          return;
        } catch (markError) {
          this.log(markError, 'attribute.updated.v1');
        }
      }
      this.log(err, 'attribute.updated.v1');
    }
  }

  /**
   * `settings.value_changed` — the LLM-augmented-search reactor (feature 006 /
   * T027). A no-op unless a settings service was supplied.
   */
  async onSettingChanged(payload: SettingChangedPayload): Promise<void> {
    const settingsService = this.deps.settingsService;
    if (!settingsService) return;
    if (payload.settingCode !== SEARCH_SETTING_CODES.LLM_ENABLED) return;
    const { emFactory, indexer } = this.deps;
    const log = this.log;
    try {
      const em = emFactory();
      // Feature 042: a global-override change touches every channel
      // that doesn't carry its own per-channel value — re-evaluate
      // the lot. Per-channel writes still target only the listed ids.
      const channels = payload.globalValueUpdated
        ? await em.find(SalesChannel, {})
        : await em.find(SalesChannel, {
            id: { $in: payload.salesChannelIds },
          });
      for (const channel of channels) {
        const enabled = await settingsService.get(
          SEARCH_SETTING_CODES.LLM_ENABLED,
          channel.id,
          booleanSchema,
        );
        if (enabled) {
          // Feature 058 — prefer the credential reference, fall back per
          // field to the legacy embedder settings.
          const { url, apiKey, model } = await resolveEmbedderConfig(
            settingsService,
            channel.id,
            this.deps.credentials,
          );
          if (url && apiKey && model) {
            await indexer.attachEmbedderForChannel(channel.code, {
              url,
              apiKey,
              model,
            });
          } else {
            // Direct generic-Settings write bypassed the toggle
            // validator; surface for ops, leave the index alone so
            // we don't poison Meilisearch with empty creds.
            log(
              new Error(
                `LLM enabled on channel ${channel.code} without complete embedder config; embedder NOT attached`,
              ),
              'settings.value_changed',
            );
          }
        } else {
          await indexer.detachEmbedderForChannel(channel.code);
        }
      }
    } catch (err) {
      log(err, 'settings.value_changed');
    }
  }
}

/**
 * The whole error, not `err.message` alone (spec 202, R-22 item 7): name,
 * message, stack, Meilisearch's task error with the index and the task, the
 * HTTP response and the cause — see `search-error-detail.ts`.
 *
 * A failed **mark** is an `error` line carrying `searchIndexMarkFailed: true`
 * (stable, for an alert), the event, the product ids and the channel: those
 * index updates are lost until the products change again or a full reindex
 * runs (review checkpoint 4). Any other handler failure stays a `warn`.
 */
function defaultLogger(err: unknown, eventName: string, context?: SearchMarkFailure | SearchSettingsDeferred): void {
  if (context !== undefined && 'searchIndexSettingsDeferred' in context) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        module: 'search',
        msg: 'search: the index settings rewrite found the index lease busy; it is deferred to the next index sync pass',
        eventName,
        ...context,
        error: describeSearchError(err),
      }),
    );
    return;
  }
  if (context !== undefined) {
    console.error(
      JSON.stringify({
        level: 'error',
        module: 'search',
        msg: 'search: could not mark products for the index; their index update is lost until they change again or a full reindex runs',
        eventName,
        ...context,
        error: describeSearchError(err),
      }),
    );
    return;
  }
  console.warn(
    JSON.stringify({
      level: 'warn',
      module: 'search',
      msg: 'search subscriber handler failed',
      eventName,
      error: describeSearchError(err),
    }),
  );
}
