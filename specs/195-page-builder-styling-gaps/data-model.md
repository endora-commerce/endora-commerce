# Data model: Page builder styling gaps (195)

Nothing here is a database table or column. Every addition is an **optional** key in stored block
props (Puck JSON inside the content envelopes of cms pages, templates and blocks, blog posts and
categories, and catalog content) or in the brand tokens row. No migration: an absent key is today's
behaviour (FR-032).

## 1. Block props, on every block wrapped by `withHideOn`

| Key | Type | Default | Validation | Notes |
| --- | --- | --- | --- | --- |
| `customCss` | `string` | absent | on save `validateBlockCss` (research R-03): parses, one root rule, allowed at-rules only, no resource-loading or script-bearing values, no `<` or `\`, ≤ 4,000 chars; whitespace-only stored as absent | Rendered through `scopeBlockCss`; a failing value renders nothing (FR-006) |

Declared in `packages/page-builder-core/src/types/hide-on.ts` beside `hideOn` and `stackOrder`
(`HideOnProps`).

## 2. `cms.Hero`

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `reveal.effect` | `'none' \| 'fade-up' \| 'words' \| 'words-rise'` | `'none'` | `words-rise` is new (R-09) |
| `revealTargets` | `'statement-and-body' \| 'statement' \| 'body'` | `'statement-and-body'` | Shown only when `reveal.effect !== 'none'` (R-08) |

## 3. `cms.Statement`

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `reveal.effect` | adds `'words-rise'` | `'none'` | Heading and body stay one reveal unit |

`revealSettingSchema` (`packages/contracts/src/page-builder-props.ts:251`) gains `words-rise`. A
section that stores it (the section field never offers it) renders `fade-up`.

## 4. `cms.Social`

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `layout` | adds `'circles'` | `'icons-with-labels'` | Icons only, labels visually hidden |
| `circleColor` | `ColorValue` (brand token or hex) | `var(--cmsb-n-100, #f1f5f9)` | Shown only for `circles` |

## 5. `cms.CarouselImage`

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `moreLabelColor` | `ColorValue` | caption colour | Shown only when `moreLabel` is non-empty |

## 6. `newsletter.Signup`

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `buttonLook` | `{ style?: ButtonStyle; fill?: ButtonFill; size?: ButtonSize }` | absent → today's button | Same fields as `forms.Form.buttonLook` |

## 7. Brand tokens (`cmsBrandTokensSchema.buttons`)

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `hoverStyle` | `'shade' \| 'invert'` | `'shade'` (absent) | `invert` writes one hover rule (R-10) and adds two contrast findings |

## 8. CSS custom properties (contract, not stored)

| Property | Read by | Default | Purpose |
| --- | --- | --- | --- |
| `--cmsc-hero-media-max-h` | `cms.Hero` media above the content | `none` | Height cap; the media is cropped around its focal point |
| `--cmsc-social-icon-c` | `cms.Social` icon | unset (falls back to `--cmsc-social-icon-base`, the block's colour, inline on the link) | Lets a rule restyle the icon on hover or focus |

## 9. Error code

| Code | Status | `details` |
| --- | --- | --- |
| `PAGE_BUILDER_BLOCK_CSS_INVALID` | 422 | `{ blockType, reason, line?, column? }` — `reason` is one of `syntax`, `scope-escape`, `at-rule`, `resource`, `script`, `overlay`, `character`, `length` |
