---
'@endora-commerce/mod-blog': minor
'@endora-commerce/contracts': minor
---

The blog is listed in each channel's sitemap.

- **`@endora-commerce/mod-blog`** contributes a `blog` sitemap source: on a channel with the blog on, the blog index, every enabled category and every published, active post of the channel, per language under its blog prefix, with alternates. Tag pages and further pages of a list are not listed. Its writes reach the sitemap within 2 minutes. While the blog is switched off its sitemap files are withheld and kept. A blog write now also refreshes the redirect map: a redirect rule to a post starts to answer once the post is published, where it used to wait for another change.
- **`@endora-commerce/contracts`** adds `BLOG_CONTENT_CHANGED_EVENT` (`blog.content_changed.v1`) and `blogContentChangedEventSchema`: published by the blog after a committed write to a post, a category, a URL key or a `blog.*` setting, with the channels it changed (`null` for every channel). It is internal and offered to no webhook.
