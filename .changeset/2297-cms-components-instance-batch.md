---
'@endora-commerce/cms-components': minor
---

**Carousels scroll by one slide on request, the sign-up form takes the page's look, and a Column inside a tab is editable again.**

- `CarouselTrackOptions` and `ContentSliderProps` gain `scrollBy` (`'view' | 'slide'`, per breakpoint, exported as `CarouselScrollBy`), offered by `CAROUSEL_TRACK_FIELDS` on `cms.ContentSlider`, `catalog.ProductSlider` and `blog.LatestPosts`. `withoutUnusedCarouselFields` hides it under the fade effect; the grid layouts hide it too. `CarouselShell` accepts `scrollBy`. With `'slide'` at the viewport's breakpoint (768 / 1024 px), an arrow click and autoplay move the track by one slide, and the dots, the arrows' disabled ends and the loop count positions instead of views. Unset or `'view'`, the paging is as before.
- `NewsletterSignupFormProps` gains `labelSize` / `labelSizePx` / `labelWeight` for the e-mail label, the attributes' labels and the topics legend; `topicSize` / `topicSizePx` / `topicWeight` for the topic labels; `noteSize` / `noteSizePx` / `noteItalic` for the consents and the footnote; and `fieldStyle` (`'filled' | 'outline'`). The sizes go through `textStyleAttrs` (a type token or Custom px, per breakpoint). Italics and the outline are the root classes `cmsc-pb-signup--notes-italic` and `cmsc-pb-signup--field-outline`; the outline is a transparent field with a `currentColor` border, text and placeholder. `newsletter.Signup`'s `responsiveFields` lists the six size fields. The button fields removed by R23 stay removed.
- `cms.Tabs`' editor render shows the tab previewed in the editor (`useEditorTabsPreview`, `@endora-commerce/page-builder-core/editor/tabs-preview`) over **Tab shown at first**. The published render is unchanged.
- `cms.Column`'s `resolvePermissions` reads Puck's `parent` and falls back to a walk that also descends into array fields' items. A Column in a Row inside a `cms.Tabs` or `cms.Accordion` panel can be duplicated, dragged and inserted beside again; before, its parent resolved to none and all three were refused.

Nothing is added to any `defaultProps`; every new prop unset renders the same markup as before.
