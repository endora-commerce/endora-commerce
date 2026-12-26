import { CMS_CONTENT_CHANGED_EVENT, SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS, type SeoEntityType } from '@endora-commerce/contracts';
import { directiveAnnouncements, type AnnounceSeoPageDirectives } from '../commands/seo-meta-override.commands.js';
import { revalidateInCalls, type SeoStorefrontRevalidator } from './storefront-revalidation.js';

/**
 * `specs/220-page-robots-canonical/` PR-1p — a canonical target changed at its owner: its address
 * (a key write), its availability (status, window, audience, membership) or its existence. Every page
 * whose **stored** canonical names it by identity is found through the reverse lookup on
 * `seo_meta_overrides_canonical_target_idx`, and the storefront's cached directives of those pages are
 * dropped at once instead of being kept for the storefront's cache window (300 s). A page naming the
 * target by a path is not found: the path is resolved per channel at evaluation, and its answer follows
 * within that window (ruling OQ-1).
 *
 * The events are the owners' own, the ones spec 213's address sources already react to; a payload
 * this handler cannot read asks for every page naming that type rather than for none.
 *
 * A `product.updated.v1` whose `changedFields` names `seo:robots` or `seo:canonical` is the product's
 * **own** directive change, which `catalog` writes. It is announced as
 * `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` for the product and the pages naming it
 * (`contracts/directives-api.md` §5), whose subscriber drops the cache.
 */

/** Each owner event a target change is announced by, and the target's SEO entity type. */
export const DIRECTIVE_TARGET_CHANGE_EVENTS: Readonly<Record<string, SeoEntityType>> = {
  'product.updated.v1': 'product',
  'product.archived.v1': 'product',
  'product.deleted.v1': 'product',
  'category.updated.v1': 'category',
  'category.url_keys.updated.v1': 'category',
  'category.deleted.v1': 'category',
  [CMS_CONTENT_CHANGED_EVENT]: 'cms_page',
};

/** CMS change kinds that change no page: blocks, templates, hooks and assets. */
const CMS_KINDS_THAT_CHANGE_NO_PAGE: ReadonlySet<string> = new Set(['block', 'template', 'hook', 'assets']);

export interface DirectiveTargetChangeDeps {
  /** The pages whose stored canonical names one of `ids` of `entityType` by identity; every type's namer for `'*'`. */
  namers(entityType: SeoEntityType, ids: readonly string[] | '*'): Promise<ReadonlyArray<{ entityType: SeoEntityType; entityId: string }>>;
  readonly revalidator: () => SeoStorefrontRevalidator;
  readonly announce: AnnounceSeoPageDirectives;
}

/** The ids a payload names, `'*'` when it cannot be read, `[]` for a change no page is part of. */
function changedIds(entityType: SeoEntityType, payload: unknown): readonly string[] | '*' {
  if (typeof payload !== 'object' || payload === null) return '*';
  const body = payload as Record<string, unknown>;
  if (entityType === 'cms_page') {
    if (typeof body['kind'] === 'string' && CMS_KINDS_THAT_CHANGE_NO_PAGE.has(body['kind'])) return [];
    const pageIds = body['pageIds'];
    return body['kind'] === 'page' && Array.isArray(pageIds) && pageIds.every((id): id is string => typeof id === 'string') ? pageIds : '*';
  }
  const id = body[entityType === 'product' ? 'productId' : 'categoryId'];
  return typeof id === 'string' ? [id] : '*';
}

/** Whether a product event reports a change of the product's own robots directive or canonical. */
function changesOwnDirectives(entityType: SeoEntityType, payload: unknown): boolean {
  const fields = (payload as { changedFields?: unknown } | null)?.changedFields;
  return entityType === 'product' && Array.isArray(fields) && (fields.includes('seo:robots') || fields.includes('seo:canonical'));
}

/**
 * Issue #3312 — `seo`'s own signal: the category changes of a commit are collected. A categories
 * import announces one event per category it changed; the bus dispatches the signal after all of
 * them, so the pages naming any of them are looked up once. Nothing else may subscribe to it.
 */
export const SEO_CATEGORY_CHANGES_COLLECTED_EVENT = 'seo.category_changes_collected.v1';

/** Past this many changed categories every page naming one is asked for, rather than listing the ids. */
const CATEGORY_IDS_MAX = 1_000;

/** The category changes of a commit, dropped as one. */
export class CategoryTargetChanges {
  private readonly ids = new Set<string>();
  private unreadable = false;
  private lastPass: Promise<void> = Promise.resolve();

  collect(payload: unknown): void {
    const ids = changedIds('category', payload);
    if (ids === '*') this.unreadable = true;
    else for (const id of ids) this.ids.add(id);
  }

  /**
   * Drop for everything collected. Resolves once every change collected before the call is handled,
   * by this pass or by the one another commit's signal started: passes run one after another. A pass
   * that fails puts its changes back, for the next one to take with its own.
   */
  drop(deps: DirectiveTargetChangeDeps): Promise<void> {
    this.lastPass = this.lastPass.catch(() => undefined).then(async () => {
      if (this.ids.size === 0 && !this.unreadable) return;
      const taken = [...this.ids];
      const every = this.unreadable || taken.length > CATEGORY_IDS_MAX;
      this.ids.clear();
      this.unreadable = false;
      try {
        await dropNamers(await deps.namers('category', every ? '*' : taken), deps);
      } catch (error) {
        if (every) this.unreadable = true;
        else for (const id of taken) this.ids.add(id);
        throw error;
      }
    });
    return this.lastPass;
  }
}

async function dropNamers(namers: ReadonlyArray<{ entityType: SeoEntityType; entityId: string }>, deps: DirectiveTargetChangeDeps): Promise<void> {
  if (namers.length === 0) return;
  await revalidateInCalls(
    deps.revalidator,
    namers.map((page) => SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(page.entityType, page.entityId)),
  );
}

export function directiveTargetChangedHandler(event: string, deps: DirectiveTargetChangeDeps): (payload: unknown) => Promise<void> {
  const entityType = DIRECTIVE_TARGET_CHANGE_EVENTS[event];
  if (entityType === undefined) throw new Error(`[seo] ${event} is not a directive target change event.`);
  return async (payload) => {
    const ids = changedIds(entityType, payload);
    if (ids !== '*' && ids.length === 0) return;
    const namers = await deps.namers(entityType, ids);
    if (ids !== '*' && changesOwnDirectives(entityType, payload)) {
      const changed = ids.map((entityId) => ({ entityType, entityId }));
      for (const event of directiveAnnouncements([...changed, ...namers])) deps.announce(event);
      return;
    }
    await dropNamers(namers, deps);
  };
}
