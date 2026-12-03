---
"@endora-commerce/contracts": minor
"@endora-commerce/cms-components": minor
"@endora-commerce/mod-cms": patch
---

The brand's buttons gain `hoverStyle: 'shade' | 'invert'` (optional; absent is `shade`, today's).
Under `invert`, `brandTokensToCss` writes one hover rule per breakpoint tier for primary and secondary
solid buttons: the scheme's background as fill, the button's hover colour for the label and border.
`assessBrandContrast` adds the matching pairs (`buttons.hoverStyle.invert/colors.primaryHover/…`), as
warnings. The brand screen offers the choice under **Buttons**.

Every `cmsc-btn` hover rule now applies only to an enabled, idle button
(`:not(:disabled):not([aria-busy='true'])`); a disabled button shows `cursor: not-allowed`, a busy
one `cursor: progress`.
