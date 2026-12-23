import { randomUUID } from 'node:crypto';
import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  filterLandingPagesChangedEventSchema,
  type FilterLandingPagesChangedEvent,
  type SitemapChange,
} from '@endora-commerce/contracts';
import type { LandingPageIndex } from './services/landing-page-index.js';

/**
 * The module's subscribers (`specs/218-filter-landing-pages/contracts/sources-and-events.md` §1;
 * research R-7, R-9; FR-022, review S2). Registered with `ctx.subscribe` in `index.ts`, so they stop
 * while the module is off; each runs under `enterSystemScope` there.
 *
 * - The three category events are collected ({@link CategoryChangeBatch}) and re-announced together as
 *   `filter_landing_pages.changed.v1` with `cause: 'category'`, naming the landing pages they affect,
 *   so whoever follows this module's addresses (spec 213's address source, the sitemap relay) is told
 *   in this module's own ids, and an import of many categories costs one read of the tree.
 * - The module's own event — from a Command (`cause: 'write'`) or from the re-announcement above —
 *   drops the landing index in every API process and the storefront's tagged copies.
 * - A category assigned to a channel or removed from it, and a deleted one, may change which
 *   categories the channel shows at all ({@link ChannelCategoriesBatch}).
 */

/** The category events whose landing pages this module re-announces. */
export const FILTER_LANDING_PAGES_CATEGORY_EVENTS = ['category.updated.v1', 'category.url_keys.updated.v1', 'category.deleted.v1'] as const;
export type LandingCategoryEventName = (typeof FILTER_LANDING_PAGES_CATEGORY_EVENTS)[number];

/**
 * What the subscriber of a category or membership event emits after collecting it, and what makes the
 * batches announce themselves. The bus dispatches the events of a commit one after another, awaiting each subscriber of
 * each — `search`'s re-index among them — so neither a tick nor a short timer spans an import. But
 * all of a commit's events are queued before the first is dispatched, and one emitted meanwhile is
 * queued behind them: the first of these signals therefore finds the whole commit collected, and the
 * rest find nothing. It stays inside the commit's own dispatch, so the writer still answers with the
 * index dropped and a shutdown still waits for it. Nothing outside this module may subscribe to it.
 */
export const LANDING_CATEGORY_CHANGES_COLLECTED_EVENT = 'filter_landing_pages.category_changes_collected.v1';

/** At most this many landing page ids per event (research R-9); a larger set is split. */
export const LANDING_CHANGED_EVENT_MAX_IDS = 1_000;

/** A category as the affected-set rule reads it — `catalogCategoryReadPort.listAll`'s records. */
export interface LandingCategoryNode {
  readonly id: string;
  readonly parentCategoryId: string | null;
  readonly deletedAt: Date | null;
}

/** A landing page as an event names it. */
export interface LandingPageRef {
  readonly id: string;
  readonly salesChannelId: string;
  readonly categoryId: string;
}

/** The category changes of one batch, by how far each reaches. */
export interface CollectedCategoryChanges {
  /** Categories whose own landing pages are affected. */
  readonly own: ReadonlySet<string>;
  /** Categories whose landing pages and every descendant's are affected. */
  readonly subtrees: ReadonlySet<string>;
}

/**
 * Whether a category event reaches the category's descendants:
 *
 * - `category.updated.v1` carries only the id, so it cannot say whether activation or the parent
 *   changed — either makes every descendant reachable or not: the category and its descendants.
 * - `category.url_keys.updated.v1`: the category only (category addresses are flat, `/c/<key>`).
 * - `category.deleted.v1`: the category only. `category.delete` refuses a category with live children
 *   (`409 CATEGORY_HAS_CHILDREN`), so a deletion makes no other landing page unreachable.
 */
function reachesDescendants(eventName: LandingCategoryEventName): boolean {
  return eventName === 'category.updated.v1';
}

/** The categories whose landing pages the changes affect; `categories` is read for the subtrees only. */
export function affectedCategoryIds(changes: CollectedCategoryChanges, categories: readonly LandingCategoryNode[]): string[] {
  const affected = new Set<string>(changes.subtrees);
  if (affected.size > 0) {
    const children = new Map<string, string[]>();
    for (const category of categories) {
      if (category.deletedAt !== null || category.parentCategoryId === null) continue;
      const list = children.get(category.parentCategoryId) ?? [];
      list.push(category.id);
      children.set(category.parentCategoryId, list);
    }
    // A Set iterates what is added while it is walked, each id once: this is the breadth-first walk.
    for (const id of affected) for (const child of children.get(id) ?? []) affected.add(child);
  }
  for (const id of changes.own) affected.add(id);
  return [...affected];
}

/** The pages as events of at most {@link LANDING_CHANGED_EVENT_MAX_IDS} ids, each naming its own channels and categories. */
export function landingChangedEvents(pages: readonly LandingPageRef[], cause: FilterLandingPagesChangedEvent['cause']): FilterLandingPagesChangedEvent[] {
  const events: FilterLandingPagesChangedEvent[] = [];
  for (let start = 0; start < pages.length; start += LANDING_CHANGED_EVENT_MAX_IDS) {
    const chunk = pages.slice(start, start + LANDING_CHANGED_EVENT_MAX_IDS);
    events.push({
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      landingPageIds: chunk.map((page) => page.id),
      salesChannelIds: [...new Set(chunk.map((page) => page.salesChannelId))],
      categoryIds: [...new Set(chunk.map((page) => page.categoryId))],
      cause,
    });
  }
  return events;
}

export interface CategoryChangeDeps {
  /** `catalogCategoryReadPort.listAll` — one read of the whole tree, deleted categories included or not. */
  listCategories(): Promise<readonly LandingCategoryNode[]>;
  /** Whether any landing page exists — without one, a category change costs no tree read. */
  hasLandingPages(): Promise<boolean>;
  /** The landing pages of those categories, every channel, in id order (the module's own table). */
  landingPagesOf(categoryIds: readonly string[]): Promise<LandingPageRef[]>;
  /** `eventBus.emit(FILTER_LANDING_PAGES_CHANGED_EVENT, event)`. */
  emit(event: FilterLandingPagesChangedEvent): void;
}

/** The category changes collected and not announced yet. One per composed module. */
export class CategoryChangeBatch {
  private own = new Set<string>();
  private subtrees = new Set<string>();
  /** The last pass asked for; passes run one at a time. */
  private last: Promise<void> = Promise.resolve();

  /** Take in one category event; `false` for a payload that names no category. */
  collect(eventName: LandingCategoryEventName, payload: unknown): boolean {
    const categoryId = (payload as { categoryId?: unknown } | null)?.categoryId;
    if (typeof categoryId !== 'string') return false;
    (reachesDescendants(eventName) ? this.subtrees : this.own).add(categoryId);
    return true;
  }

  /**
   * Announce what is collected: one read of the tree at most, one of the landing pages, and one
   * `changed` event (more only past {@link LANDING_CHANGED_EVENT_MAX_IDS} ids). Resolves once every
   * change collected before the call is announced, also when another call's pass took it. A pass that
   * fails rejects for its caller and leaves its changes to the next one.
   */
  announce(deps: CategoryChangeDeps): Promise<void> {
    this.last = this.last.catch(() => undefined).then(() => this.pass(deps));
    return this.last;
  }

  private async pass(deps: CategoryChangeDeps): Promise<void> {
    const { own, subtrees } = this;
    if (own.size === 0 && subtrees.size === 0) return;
    this.own = new Set();
    this.subtrees = new Set();
    try {
      if (subtrees.size > 0 && !(await deps.hasLandingPages())) return;
      const categories = subtrees.size > 0 ? await deps.listCategories() : [];
      const pages = await deps.landingPagesOf(affectedCategoryIds({ own, subtrees }, categories));
      for (const event of landingChangedEvents(pages, 'category')) deps.emit(event);
    } catch (err) {
      for (const id of own) this.own.add(id);
      for (const id of subtrees) this.subtrees.add(id);
      throw err;
    }
  }
}

export interface LandingChangedHandlerDeps {
  readonly index: Pick<LandingPageIndex, 'publishDrop'>;
  /** `filterLandingPagesRevalidator.revalidate` — best effort, never throws. */
  revalidate(tags: string[]): Promise<void>;
}

/**
 * The handler of `filter_landing_pages.changed.v1`: every process drops the indexes of the channels
 * named and the emptiness records of the categories named (this one at once, the others on
 * `b2b:filter_landing_pages:changed`), and the storefront drops `all` and each named category's tag. A payload it cannot read drops everything.
 */
export function createLandingChangedHandler(deps: LandingChangedHandlerDeps): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const parsed = filterLandingPagesChangedEventSchema.safeParse(payload);
    const tags: string[] = [FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all];
    if (!parsed.success) {
      await deps.index.publishDrop(null);
      await deps.revalidate(tags);
      return;
    }
    await deps.index.publishDrop(parsed.data.salesChannelIds, parsed.data.categoryIds);
    for (const categoryId of parsed.data.categoryIds) tags.push(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(categoryId));
    await deps.revalidate(tags);
  };
}

/** The events after which a channel may show other categories than before. */
export const CHANNEL_CATEGORIES_EVENTS = ['sales_channels.membership_changed', 'category.deleted.v1'] as const;

export interface ChannelCategoriesDeps extends LandingChangedHandlerDeps {
  /** The sitemap source's `notify`. */
  reportSitemap(change: SitemapChange): void;
}

/**
 * Which categories a channel shows may have changed, for every category there at once (issue #2680):
 * a channel with no category assigned shows them all, so the first one assigned, or the last one
 * removed or deleted, decides about every other. Nothing in the event says whether it was that one.
 *
 * `sales_channels.membership_changed` of a category concerns its channel; `category.deleted.v1`
 * every channel, since a deleted category is no assignment. The indexes and the storefront's copies
 * are dropped and the sitemap told to render the type again there; the emptiness records stay, as no
 * product changed.
 *
 * A bulk assignment announces every category by itself, one after another, and the writer waits. So
 * the channels are collected and handled once per commit, on the same signal as the category changes
 * ({@link LANDING_CATEGORY_CHANGES_COLLECTED_EVENT}). One per composed module.
 */
export class ChannelCategoriesBatch {
  private channels = new Set<string>();
  private everyChannel = false;
  /** The last pass asked for; passes run one at a time. */
  private last: Promise<void> = Promise.resolve();

  /** Take in one event; `false` for one that changes no channel's categories. */
  collect(eventName: (typeof CHANNEL_CATEGORIES_EVENTS)[number], payload: unknown): boolean {
    if (eventName === 'category.deleted.v1') {
      this.everyChannel = true;
      return true;
    }
    const { entityType, channelId } = (payload ?? {}) as { entityType?: unknown; channelId?: unknown };
    if (entityType !== 'category' || typeof channelId !== 'string') return false;
    this.channels.add(channelId);
    return true;
  }

  /** Handle what is collected; resolves once every change collected before the call is handled. */
  announce(deps: ChannelCategoriesDeps): Promise<void> {
    this.last = this.last.catch(() => undefined).then(() => this.pass(deps));
    return this.last;
  }

  private async pass(deps: ChannelCategoriesDeps): Promise<void> {
    if (!this.everyChannel && this.channels.size === 0) return;
    const salesChannelIds = this.everyChannel ? null : [...this.channels];
    this.channels = new Set();
    this.everyChannel = false;
    await deps.index.publishDrop(salesChannelIds, []);
    deps.reportSitemap({ salesChannelIds, entityIds: null });
    await deps.revalidate([FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all]);
  }
}
