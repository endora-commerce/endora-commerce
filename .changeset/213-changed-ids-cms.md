---
'@endora-commerce/mod-cms': patch
---

Every CMS page write now names its pages by id on `cms.content_changed.v1` (`pageIds`). Create and duplicate name the new page, and a content save names the page. A publish, archive, unarchive, update or delete names the page and its descendants. The `cms_page` address source reads them back through `changedIds`. It answers no page for a block, template, hook or assets change, the named pages for a page change, and every page for a page change without ids. So, after an edit, URL redirects re-checks only the pages it may have moved.
