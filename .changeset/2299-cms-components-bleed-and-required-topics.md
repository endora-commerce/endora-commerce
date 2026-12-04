---
'@endora-commerce/cms-components': patch
---

**A carousel bleeding past both edges starts at the content edge and moves by a slide without a jump. A required topics choice is marked, and the sign-up's messages read the page's language.**

- `.cmsc-pb-carousel--bleed-both` is now an inline-size container. Its track's start inset (`padding-left`) and snap inset (`scroll-padding-left`) are both `calc(50vw - 50cqw)`, measured from the carousel's own width, which is the page container whatever the theme's container and gutter.
  - **The bug:** the snap inset was a percentage of the track, which spans the window, so it resolved to 0. The browser snapped the first slide to the window's edge, and every scripted move (an arrow, a dot, autoplay, `scrollBy: 'slide'` with `transitionMs`) ended with a jump of the inset.
  - **The fallback:** a browser without container units keeps the percentage start inset. `bleed: 'end'` is unchanged.
- `newsletter.Signup`: with `topicsRequired` and topics, the topics legend carries the consents' `cmsc-pb-signup__required` asterisk (`aria-hidden`). It also carries a visually hidden " (required)", so screen readers hear it in the group's name. `CmsNewsletterSignupText` gains `required`, the page language's word, with English as the fallback.
- `newsletter.Signup`'s messages (`pending`, `active`, `consent`, `email`, `topics`, `unavailable`) read the page language's text where the block's own is empty or equal to the English default a new block is given. The block's own text still wins. `CmsNewsletterSignupText` gains the six keys. Before, a Polish page showed these messages in English.
