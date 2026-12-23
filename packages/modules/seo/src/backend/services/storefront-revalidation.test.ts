import { describe, expect, it, vi } from 'vitest';
import { SEO_META_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import { revalidateInCalls, seoMetaChangedHandler } from './storefront-revalidation.js';

/**
 * Issue #2688 — `seo` answers its own `SEO_META_CHANGED_EVENT` by asking the storefront to drop
 * the cached override reads of each target. The event is the signal every writer of category and
 * CMS page overrides announces through — the editor's Commands today, a bulk import later. This
 * file holds the handler; `ctx.subscribe` gates it on the module's presence, and that a real admin
 * save reaches the storefront is `backend/test/contract/seo/storefront-seo-meta.test.ts`.
 */

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function revalidator(): { revalidate: ReturnType<typeof vi.fn<(tags: string[]) => Promise<void>>> } {
  return { revalidate: vi.fn<(tags: string[]) => Promise<void>>().mockResolvedValue(undefined) };
}

const event = (targets: unknown[]): unknown => ({ eventId: 'e-1', occurredAt: new Date().toISOString(), targets });

describe('seoMetaChangedHandler (#2688)', () => {
  it('drops the cached override reads of every target', async () => {
    const r = revalidator();
    await seoMetaChangedHandler(() => r)(
      event([
        { entityType: 'category', entityId: id(1) },
        { entityType: 'cms_page', entityId: id(2) },
      ]),
    );
    expect(r.revalidate).toHaveBeenCalledOnce();
    expect(r.revalidate).toHaveBeenCalledWith([
      SEO_META_STOREFRONT_CACHE_TAGS.entity('category', id(1)),
      SEO_META_STOREFRONT_CACHE_TAGS.entity('cms_page', id(2)),
    ]);
  });

  it('posts a full event of 1 000 targets in one call', async () => {
    const r = revalidator();
    await seoMetaChangedHandler(() => r)(event(Array.from({ length: 1000 }, (_, n) => ({ entityType: 'category', entityId: id(n) }))));
    expect(r.revalidate.mock.calls.map(([tags]) => tags.length)).toEqual([1000]);
  });

  it('posts more tags in bounded calls, each tag once', async () => {
    const r = revalidator();
    const tags = Array.from({ length: 2450 }, (_, n) => `t${n}`);
    await revalidateInCalls(() => r, [...tags, 't0']);
    expect(r.revalidate.mock.calls.map(([call]) => call.length)).toEqual([1000, 1000, 450]);
    expect(r.revalidate.mock.calls.flatMap(([call]) => call)).toEqual(tags);
  });

  it('posts nothing for a payload it cannot read, and throws for the bus to log', async () => {
    const r = revalidator();
    await expect(
      seoMetaChangedHandler(() => r)(event([{ entityType: 'product', entityId: id(1) }])),
    ).rejects.toThrow(/did not parse/);
    expect(r.revalidate).not.toHaveBeenCalled();
  });
});

/**
 * `specs/220-page-robots-canonical/` T016 — `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` drops the storefront's
 * cached directives (`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity`) of the written page and every page
 * naming it, which the Commands put among the targets (FR-030).
 */
describe('seoPageDirectivesChangedHandler (220 T016)', () => {
  const directivesEvent = (targets: unknown[]): unknown => ({
    eventId: 'e-2',
    occurredAt: new Date().toISOString(),
    targets,
    salesChannelIds: null,
  });

  it('drops the cached directives of every target, products included', async () => {
    const { seoPageDirectivesChangedHandler } = await import('./storefront-revalidation.js');
    const { SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS } = await import('@endora-commerce/contracts');
    const r = revalidator();
    await seoPageDirectivesChangedHandler(() => r)(
      directivesEvent([
        { entityType: 'category', entityId: id(1) },
        { entityType: 'product', entityId: id(2) },
        { entityType: 'cms_page', entityId: id(3) },
      ]),
    );
    expect(r.revalidate).toHaveBeenCalledWith([
      SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('category', id(1)),
      SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', id(2)),
      SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('cms_page', id(3)),
    ]);
  });

  it('posts a full event of 1 000 targets in one call', async () => {
    const { seoPageDirectivesChangedHandler } = await import('./storefront-revalidation.js');
    const r = revalidator();
    const targets = Array.from({ length: 1000 }, (_, n) => ({ entityType: 'product', entityId: id(n) }));
    await seoPageDirectivesChangedHandler(() => r)(directivesEvent(targets));
    expect(r.revalidate.mock.calls.map(([tags]) => tags.length)).toEqual([1000]);
  });

  it('posts nothing for a payload it cannot read, and throws for the bus to log', async () => {
    const { seoPageDirectivesChangedHandler } = await import('./storefront-revalidation.js');
    const r = revalidator();
    await expect(seoPageDirectivesChangedHandler(() => r)(directivesEvent([]))).rejects.toThrow(/did not parse/);
    expect(r.revalidate).not.toHaveBeenCalled();
  });
});
