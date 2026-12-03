---
"@endora-commerce/page-builder-core": minor
"@endora-commerce/cms-components": minor
"@endora-commerce/contracts": minor
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-blog": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-i18n": patch
---

Every page-builder block wrapped by `withHideOn` gains a **Custom CSS** field (`customCss`), last, on a
new **Advanced** settings tab. The text applies to that block only: `withHideOn` renders it as
`<style>@scope ([data-pb-css="<hash>"]) { :scope { … } }</style>` inside the block's wrapper, keyed by
a hash of the text, so the same snippet pasted into another block works there. A block without custom
CSS renders the markup it rendered before.

- `@endora-commerce/page-builder-core` exports `scopeBlockCss`, `blockCssHash`, `BLOCK_CSS_ATTRIBUTE`
  and `BLOCK_CSS_MAX_LENGTH` from the main entry (no dependency), and a new backend-only subpath
  `@endora-commerce/page-builder-core/block-css` with `validateBlockCss` and
  `findBlockCssRefusalInTrees`, which parse with `postcss` (a new dependency of this package). Do not
  import the subpath into a browser bundle. `HideOnProps` gains `customCss`; `SettingsTab` gains
  `'advanced'`; `componentHasAdvancedFields` and `CUSTOM_CSS_FIELD_KEY` are exported from
  `editor/field-tabs`.
- `@endora-commerce/contracts` adds `ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID` (422, declared by the
  i18n module). The cms page, template and block content writes, the blog post and category writes,
  and the catalog product and category content writes refuse custom CSS that does not parse, leaves
  the block's rule, loads a resource or paints another element (`url()`, `image()`, `image-set()`,
  `src()`, `element()`, `@import`, `@font-face`), sets `position: fixed`,
  registers a page-wide name (`@keyframes`, `@layer`, `@property`, …), contains `<` or `\`, or exceeds
  4,000 characters. A module of your own that stores page-builder content should call
  `findBlockCssRefusalInTrees` before its write.
- `@endora-commerce/cms-components`: the hero reads `--cmsc-hero-media-max-h` (default `none`) to cap
  the height of its media above the text, cropping around the focal point. The hide-on rules are now
  `!important`, so a block's own `display` cannot reveal it where it is hidden.
