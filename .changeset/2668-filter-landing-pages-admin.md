---
'@endora-commerce/mod-filter-landing-pages': minor
'@endora-commerce/contracts': minor
'@endora-commerce/mod-cms': minor
---

`filter_landing_pages` has an admin surface: a list at `/filter-landing-pages` under the catalogue, filtered by channel, category, state, activity and a missing language, and an editor that picks the channel, the category and the filter values, writes one version per channel language, checks the page live (addresses, approximate product counts, warnings, refusals placed under their fields) and saves once. Two palette actions open the list and a new page. Both permissions now also advise `sales_channels:read`. A save refusal carries its input's path in `details.field`, and a live check with no offered language reads no category subtree.

`@endora-commerce/contracts` adds the admin zone `filter_landing_page.content.editor` and its props, `FilterLandingPageContentEditorZoneProps`. `@endora-commerce/mod-cms` fills that zone with its Page Builder canvas, gated on `cms.read`, as it does for category and product content. Opening a document stored by an earlier builder no longer counts as an edit there: the defaults the canvas adds while it loads are kept from the host until something is edited.
