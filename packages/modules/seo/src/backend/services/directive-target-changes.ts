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
    if (namers.length === 0) return;
    await revalidateInCalls(
      deps.revalidator,
      namers.map((page) => SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(page.entityType, page.entityId)),
    );
  };
}
