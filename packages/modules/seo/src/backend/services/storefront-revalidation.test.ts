import { describe, expect, it, vi } from 'vitest';
import { SEO_META_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import { seoMetaChangedHandler } from './storefront-revalidation.js';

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

  it('posts a large batch in bounded calls, each tag once', async () => {
    const r = revalidator();
    const targets = Array.from({ length: 450 }, (_, n) => ({ entityType: 'category', entityId: id(n) }));
    await seoMetaChangedHandler(() => r)(event([...targets, targets[0]]));
    expect(r.revalidate).toHaveBeenCalledTimes(3);
    const all = r.revalidate.mock.calls.flatMap(([tags]) => tags);
    expect(all).toHaveLength(450);
    expect(new Set(all).size).toBe(450);
    for (const [tags] of r.revalidate.mock.calls) expect(tags.length).toBeLessThanOrEqual(200);
  });

  it('posts nothing for a payload it cannot read, and throws for the bus to log', async () => {
    const r = revalidator();
    await expect(
      seoMetaChangedHandler(() => r)(event([{ entityType: 'product', entityId: id(1) }])),
    ).rejects.toThrow(/did not parse/);
    expect(r.revalidate).not.toHaveBeenCalled();
  });
});
