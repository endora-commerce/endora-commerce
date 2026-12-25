import {
  SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS,
  SEO_META_CHANGED_EVENT,
  SEO_META_STOREFRONT_CACHE_TAGS,
  SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
  seoMetaChangedEventSchema,
  seoPageDirectivesChangedEventSchema,
} from '@endora-commerce/contracts';

/**
 * At most this many tags in one call to the storefront's revalidate endpoint: one call per event, since
 * neither event names more pages. The calls run one after the other while the writer waits, and an import
 * changes up to 50 000 pages, so their number counts, not their size.
 */
const TAGS_PER_CALL = 1000;

/** What the handler needs of `StorefrontRevalidator`: a no-op while it is not configured, and it never throws. */
export interface SeoStorefrontRevalidator {
  revalidate(tags: string[]): Promise<void>;
}

/**
 * Issue #2688 — the subscriber of `SEO_META_CHANGED_EVENT`: drops the storefront's cached override
 * reads (`SEO_META_STOREFRONT_CACHE_TAGS.entity`) of every category and CMS page the event names,
 * each tag once, in calls of at most {@link TAGS_PER_CALL} tags.
 *
 * The event is the one signal for "a category's or CMS page's overrides changed": the editor's
 * Commands announce through it, and so does any other writer of those rows, so the tags and the
 * batching live here once. Returned to the bus, so a write that dispatches in a bus scope answers
 * once the storefront has been told. A payload that does not parse drops nothing and throws: its
 * emitter is this module, so it is a defect to see, and the bus isolates and logs a throwing
 * handler without failing the write that emitted it.
 */
export function seoMetaChangedHandler(
  revalidator: () => SeoStorefrontRevalidator,
): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const parsed = seoMetaChangedEventSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`[seo] ${SEO_META_CHANGED_EVENT} did not parse; nothing revalidated: ${parsed.error.message}`);
    }
    await revalidateInCalls(
      revalidator,
      parsed.data.targets.map((t) => SEO_META_STOREFRONT_CACHE_TAGS.entity(t.entityType, t.entityId)),
    );
  };
}

/**
 * `specs/220-page-robots-canonical/` (FR-030, `contracts/directives-api.md` §5) — the subscriber of
 * `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`: drops the storefront's cached directives
 * (`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity`) of every page the event names — the written page
 * and every page whose stored canonical names it — on the same terms as {@link seoMetaChangedHandler}.
 */
export function seoPageDirectivesChangedHandler(
  revalidator: () => SeoStorefrontRevalidator,
): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const parsed = seoPageDirectivesChangedEventSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`[seo] ${SEO_PAGE_DIRECTIVES_CHANGED_EVENT} did not parse; nothing revalidated: ${parsed.error.message}`);
    }
    await revalidateInCalls(
      revalidator,
      parsed.data.targets.map((t) => SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(t.entityType, t.entityId)),
    );
  };
}

/** Each tag once, in calls of at most {@link TAGS_PER_CALL}. */
export async function revalidateInCalls(revalidator: () => SeoStorefrontRevalidator, all: readonly string[]): Promise<void> {
  const tags = [...new Set(all)];
  for (let i = 0; i < tags.length; i += TAGS_PER_CALL) {
    await revalidator().revalidate(tags.slice(i, i + TAGS_PER_CALL));
  }
}
