---
"@endora-commerce/cms-components": minor
"@endora-commerce/mod-cms": patch
---

- `cms.Social` adds the `circles` layout: icons only, each in a filled circle 2.2 times the icon size,
  coloured by the new `circleColor`; hover and keyboard focus turn the circle to the brand's primary
  colour and the icon to on-primary. In every layout the icon colour moved off the SVG: the link
  carries it as `--cmsc-social-icon-base`, and `--cmsc-social-icon-c`, set by any rule, overrides it —
  so a stylesheet can restyle the icon on hover without `!important`. The rendered colours are
  unchanged.
- `cms.CarouselImage` adds `moreLabelColor`, an accent colour for the read-more label and its icon;
  unset, the label keeps the caption's colour.
