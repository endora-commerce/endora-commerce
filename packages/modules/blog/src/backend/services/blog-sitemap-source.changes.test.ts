import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { createBlogSitemapSource, reportBlogSitemapChange } from './blog-sitemap-source.js';

/** `specs/217-sitemap-index/` T044a — the blog reports its own changes to the sitemap, as the whole type. */
describe('reportBlogSitemapChange', () => {
  const source = () =>
    createBlogSitemapSource({
      emFactory: () => ({}) as EntityManager,
      settings: { getResolved: async () => ({ enabled: true, urlPrefix: 'blog', urlPrefixByLanguage: {}, latestCount: 5, postsPerPage: 12 }) },
    });
  const event = (salesChannelIds: unknown) => ({ eventId: 'e', occurredAt: '2026-12-22T10:00:00.000Z', salesChannelIds });

  it('reaches nobody, and throws nothing, before the source is connected', () => {
    expect(() => reportBlogSitemapChange(source(), event(['a']))).not.toThrow();
  });

  it('reports the whole type on the channels the event names, or on every channel', () => {
    const blog = source();
    const notify = vi.fn();
    blog.connect(notify);
    reportBlogSitemapChange(blog, event(['a', 'b']));
    reportBlogSitemapChange(blog, event(null));
    reportBlogSitemapChange(blog, {});
    expect(notify.mock.calls).toEqual([
      [{ salesChannelIds: ['a', 'b'], entityIds: null }],
      [{ salesChannelIds: null, entityIds: null }],
      [{ salesChannelIds: null, entityIds: null }],
    ]);
  });
});
