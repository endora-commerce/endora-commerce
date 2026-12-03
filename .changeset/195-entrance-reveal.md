---
"@endora-commerce/contracts": minor
"@endora-commerce/cms-components": minor
"@endora-commerce/mod-cms": patch
---

The entrance reveal now plays on content that is on screen when the page opens. **A section, hero or
statement that already stores a reveal and stands above the fold starts animating on load after this
release** — before, it was skipped there.

- An element with a reveal renders `data-cmsc-reveal-el="<effect>"` (and `data-cmsc-reveal-desktop`
  for desktop-only), and the stylesheet plays the entrance as a CSS animation from the first paint,
  inside `prefers-reduced-motion: no-preference`. Content further down keeps the scroll-triggered
  reveal. Without JavaScript the text still ends visible; nothing animates in the editor canvas.
  `revealElementAttrs` is exported beside `useReveal`.
- `revealSettingSchema.effect` adds `'words-rise'`: each word fades in while rising 20 px into place,
  800 ms, 30 ms apart. `cms.Hero` and `cms.Statement` offer it.
- `cms.Hero` adds `revealTargets` (`'statement-and-body'` by default, `'statement'`, `'body'`). Each
  chosen text is observed on its own, and its word stagger starts at 0. The content stack no longer
  carries the reveal state.
