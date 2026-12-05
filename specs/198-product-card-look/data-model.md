# Data model: Product card look and carousel caption alignment

No entity, table or migration. Everything is a page-builder block prop stored in the page's JSON;
every new prop is optional and unset renders today's markup (FR-015). Types live in
`packages/cms-components/src/schema/component-types.ts`.

## `ProductListingAdditions` (catalog.ProductSlider, catalog.ProductGrid)

| Prop | Type | Unset | Field (label) | Offered when |
| --- | --- | --- | --- | --- |
| `cardRadius` | `CornerRadius` (`none`·`small`·`medium`·`large`) | each style's 8 px | `CORNER_RADIUS_FIELD` ("Rounded corners") | always |
| `imageRatio` | `string \| ResponsiveProp<string>` — aspect token or `w:h` | square | `createAspectRatioField` ("Image ratio"), no `auto` | always |
| `hoverZoom` | `boolean` | off | `hoverZoomField()` | always |
| `cardTitleSize` | `SectionTextSize \| ResponsiveProp<SectionTextSize>` | style's own | `sizeFieldWithDefault('Card title size')` | always |
| `cardTitleSizePx` | `number \| ResponsiveProp<number>` (10–80) | — | `sizePxField` | `cardTitleSize` uses Custom |
| `cardTitleLineHeight` | `number \| ResponsiveProp<number>` (0.8–3) | style's own | `lineHeightField` | `cardTitleSize` uses Custom |
| `readMoreAlign` | `'start' \| 'end'` | start | radio ("Read-more alignment") | showcase style |
| `readMoreIcon` | `'none' \| 'arrow' \| 'plus'` (`PostReadMoreIcon`) | none | select ("Read-more icon") | showcase style |
| `readMoreWeight` | `TextWeight` | 600 | `textWeightField('Read-more weight')` | showcase style |
| `cardPadding` | `SectionGap \| ResponsiveProp<SectionGap>` | none | `gapField('Card padding')` | always |
| `cardPaddingPx` | `number \| ResponsiveProp<number>` (0–80) | — | `gapPxField` | `cardPadding` uses Custom |
| `cardTextPadding` | `SectionGap \| ResponsiveProp<SectionGap>` | style's own | `gapField('Text padding')` | always |
| `cardTextPaddingPx` | `number \| ResponsiveProp<number>` (0–80) | — | `gapPxField` | `cardTextPadding` uses Custom |
| `cardSummaryTone` | `'muted' \| 'text'` | muted | select ("Short description colour") | the card shows the summary |

The card shows the summary when `cardTextLine === 'summary'`, or `cardTextLine` is unset/`default`
and `cardVariant === 'showcase'`.

## `ContentSliderProps` (cms.Carousel)

| Prop | Type | Unset | Field (label) | Offered when |
| --- | --- | --- | --- | --- |
| `alignCaptions` | `boolean \| ResponsiveProp<boolean>` | off | `createToggleField`, responsive ("Align captions") | always (both layouts) |

## Rendered contract

- Listing root (`BoxStyled`): class `cmsc-pb-product-listing` plus one modifier class per chosen
  option, and custom properties `--cmsc-product-*` (per tier `-md`, `-lg` when published). Nothing
  is added when nothing is chosen.
- Carousel root: `cmsc-pb-carousel--captions-sm|md|lg` per tier on which `alignCaptions` is true.
