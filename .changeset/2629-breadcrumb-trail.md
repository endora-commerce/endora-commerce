---
'@endora-commerce/admin-kit': patch
'@endora-commerce/admin-shell': patch
'@endora-commerce/mod-organizations': patch
---

A module's admin screen can now add its own breadcrumb crumbs with `useBreadcrumbTrail` from `@endora-commerce/admin-kit/components`, for example the name of the record it shows. The admin shell appends them to the trail it derives from the route. A crumb whose label is still empty while the record loads reads "…", never the record's id. A path no route derives a trail for shows the screen's crumbs in place of the raw URL segments. The crumbs disappear with the screen and are ignored on any other path. The organization detail screen uses the hook and shows the organization's name in the breadcrumb.
