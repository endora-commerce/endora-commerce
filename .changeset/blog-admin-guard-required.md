---
"@endora-commerce/mod-blog": patch
---

`registerBlogAdminRoutes` requires `requireAdmin` and refuses to register the blog's admin routes without it, instead of registering them with a guard that admits every request. The blog's `requireAdmin` cradle entry is typed as required.
