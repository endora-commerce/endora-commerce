import { randomUUID } from 'node:crypto';
import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  filterLandingPagesChangedEventSchema,
  type FilterLandingPagesChangedEvent,
} from '@endora-commerce/contracts';
import type { LandingPageIndex } from './services/landing-page-index.js';

/**
 * The module's subscribers (`specs/218-filter-landing-pages/contracts/sources-and-events.md` §1;
 * research R-7, R-9; FR-022, review S2). Registered with `ctx.subscribe` in `index.ts`, so they stop
 * while the module is off; each runs under `enterSystemScope` there.
 *
 * - The three category events are re-announced as `filter_landing_pages.changed.v1` with
 *   `cause: 'category'`, naming the landing pages they affect, so whoever follows this module's
 *   addresses (spec 213's address source, the sitemap relay) is told in this module's own ids.
 * - The module's own event — from a Command (`cause: 'write'`) or from the re-announcement above —
 *   drops the landing index in every API process and the storefront's tagged copies.
 */

/** The category events whose landing pages this module re-announces. */
export const FILTER_LANDING_PAGES_CATEGORY_EVENTS = ['category.updated.v1', 'category.url_keys.updated.v1', 'category.deleted.v1'] as const;
export type LandingCategoryEventName = (typeof FILTER_LANDING_PAGES_CATEGORY_EVENTS)[number];

/** At most this many landing page ids per event (research R-9); a larger set is split. */
export const LANDING_CHANGED_EVENT_MAX_IDS = 1_000;

/** A category as the affected-set rule reads it — `catalogCategoryReadPort.listAll`'s records. */
export interface LandingCategoryNode {
  readonly id: string;
  readonly parentCategoryId: string | null;
  readonly isActive: boolean;
  readonly deletedAt: Date | null;
}

/** A landing page as an event names it. */
export interface LandingPageRef {
  readonly id: string;
  readonly salesChannelId: string;
  readonly categoryId: string;
}

/**
 * The categories whose landing pages a category event affects:
 *
 * - `category.updated.v1` carries only the id, so it cannot say whether activation or the parent
 *   changed — either makes every descendant reachable or not: the category and its descendants.
 * - `category.url_keys.updated.v1`: the category only (category addresses are flat, `/c/<key>`).
 * - `category.deleted.v1`: the category, and every category the read shows with an ancestor
 *   missing (deleted, or absent from the read) or inactive.
 */
export function affectedCategoryIds(eventName: LandingCategoryEventName, categoryId: string, categories: readonly LandingCategoryNode[]): string[] {
  if (eventName === 'category.url_keys.updated.v1') return [categoryId];
  const live = new Map(categories.filter((category) => category.deletedAt === null).map((category) => [category.id, category]));

  if (eventName === 'category.updated.v1') {
    const children = new Map<string, string[]>();
    for (const category of live.values()) {
      if (category.parentCategoryId === null) continue;
      const list = children.get(category.parentCategoryId) ?? [];
      list.push(category.id);
      children.set(category.parentCategoryId, list);
    }
    const subtree = new Set<string>([categoryId]);
    const queue = [categoryId];
    while (queue.length > 0) {
      for (const child of children.get(queue.shift()!) ?? []) {
        if (subtree.has(child)) continue;
        subtree.add(child);
        queue.push(child);
      }
    }
    return [...subtree];
  }

  const affected = new Set<string>([categoryId]);
  for (const category of live.values()) {
    const seen = new Set<string>([category.id]);
    let parentId = category.parentCategoryId;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = live.get(parentId);
      if (parent === undefined || !parent.isActive) {
        affected.add(category.id);
        break;
      }
      parentId = parent.parentCategoryId;
    }
  }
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

export interface CategoryChangeHandlerDeps {
  /** `catalogCategoryReadPort.listAll` — one read of the whole tree, deleted categories included or not. */
  listCategories(): Promise<readonly LandingCategoryNode[]>;
  /** Whether any landing page exists — a category import then costs no tree read per category. */
  hasLandingPages(): Promise<boolean>;
  /** The landing pages of those categories, every channel, in id order (the module's own table). */
  landingPagesOf(categoryIds: readonly string[]): Promise<LandingPageRef[]>;
  /** `eventBus.emit(FILTER_LANDING_PAGES_CHANGED_EVENT, event)`. */
  emit(event: FilterLandingPagesChangedEvent): void;
}

/** The handler of one category event: re-announce its landing pages, or nothing when it has none. */
export function createCategoryChangeHandler(eventName: LandingCategoryEventName, deps: CategoryChangeHandlerDeps): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const categoryId = (payload as { categoryId?: unknown } | null)?.categoryId;
    if (typeof categoryId !== 'string') return;
    const readsTree = eventName !== 'category.url_keys.updated.v1';
    if (readsTree && !(await deps.hasLandingPages())) return;
    const categories = readsTree ? await deps.listCategories() : [];
    const pages = await deps.landingPagesOf(affectedCategoryIds(eventName, categoryId, categories));
    for (const event of landingChangedEvents(pages, 'category')) deps.emit(event);
  };
}

export interface LandingChangedHandlerDeps {
  readonly index: Pick<LandingPageIndex, 'publishDrop'>;
  /** `filterLandingPagesRevalidator.revalidate` — best effort, never throws. */
  revalidate(tags: string[]): Promise<void>;
}

/**
 * The handler of `filter_landing_pages.changed.v1`: every process drops the indexes of the channels
 * named (this one at once, the others on `b2b:filter_landing_pages:changed`), and the storefront
 * drops `all` and each named category's tag. A payload it cannot read drops everything.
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
    await deps.index.publishDrop(parsed.data.salesChannelIds);
    for (const categoryId of parsed.data.categoryIds) tags.push(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(categoryId));
    await deps.revalidate(tags);
  };
}
