---
"@endora-commerce/cms-components": minor
"@endora-commerce/mod-newsletter": patch
---

`newsletter.Signup` adds `buttonLook` — `style`, `fill` and `size`, the same three controls as
`forms.Form` — in both button placements and with or without the button icon. Unset, the button renders
exactly as before. Set, it also carries `cmsc-btn cmsc-btn--<style>-<fill> cmsc-btn--<size>` and
`cmsc-pb-signup__button--look`, so its colours, hover (the brand's hover style included) and disabled
state are the button system's. `ButtonView` exports `buttonLookClasses(look)`, the class list for a
block that draws its own `<button>`.
