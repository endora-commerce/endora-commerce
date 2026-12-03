# Contract: block and brand additions

Every key below is optional; absent is today's behaviour. Editor labels are translated in the
module bundle of the block's owner (`packages/modules/cms/i18n/{en,pl}.json`,
`packages/modules/newsletter/i18n/{en,pl}.json`), which the parity tests in
`admin/test/modules/cms/page-builder-field-i18n.test.ts` and
`backend/test/unit/_i18n/registered-bundles-shape.test.ts` enforce.

## `cms.Hero`

- `reveal.effect`: adds `words-rise`. Label: "Words rise" / "Słowa wjeżdżające z dołu".
- `revealTargets`: radio, shown when an effect is set.
  - `statement-and-body` — "Statement and body" / "Statement i treść"
  - `statement` — "Statement only" / "Tylko statement"
  - `body` — "Body only" / "Tylko treść"
- Rendered: each target text carries its own reveal state. In a live render (not the editor
  canvas) a target carries `data-cmsc-reveal-el="<effect>"`. Word spans restart `--i` at 0 in each
  target.
- `--cmsc-hero-media-max-h`: see `block-custom-css.md` §5.

## `cms.Statement`

- `reveal.effect`: adds `words-rise`. Heading and body animate as one unit with one continuous
  stagger.

## Reveal timing (fixed, not options)

| Effect | Per item | Stagger | Cap |
| --- | --- | --- | --- |
| `fade-up` (unchanged) | 600 ms ease-out, 24 px | — | — |
| `words` (unchanged) | 500 ms ease-out, opacity | 40 ms | 1,600 ms |
| `words-rise` (new) | 800 ms ease-out, opacity + 20 px rise, words `inline-block` | 30 ms | 1,600 ms |

## `cms.Social`

- `layout`: adds `circles` ("Icons in circles" / "Ikony w kółkach").
- `circleColor`: colour field, shown for `circles` ("Circle color" / "Kolor koła").
- Hover and `:focus-visible` in `circles`: circle `--cmsb-color-primary`, icon
  `--cmsb-color-on-primary`.
- The icon colour is never inline on the SVG: the link carries the block's (or network's) colour as
  `--cmsc-social-icon-base`, and `--cmsc-social-icon-c`, set by any rule (the circles' hover, custom
  CSS), overrides it.

## `cms.CarouselImage`

- `moreLabelColor`: colour field, shown when `moreLabel` is set ("Read-more label color" /
  "Kolor etykiety „Więcej”"). The label and its icon take it. Absent: the caption colour.

## `newsletter.Signup`

- `buttonLook`: object `{ style, fill, size }` ("Button" / "Przycisk"), the same three fields and
  options as `forms.Form.buttonLook`. Absent: today's `cmsc-pb-signup__button`. Present: the button
  also carries `cmsc-btn cmsc-btn--<style>-<fill> cmsc-btn--<size>`, in both placements, with or
  without the icon.

## Brand: `buttons.hoverStyle`

- `'shade' | 'invert'`, absent = `shade`. Admin: a select in the Buttons section ("Hover" /
  "Najechanie": "Darker shade" / "Ciemniejszy odcień", "Invert" / "Odwrócenie").
- `invert`: on hover, a primary or secondary solid button's fill becomes the scheme's background
  colour and its label and border take the button's hover colour. Outline, text, light and dark
  buttons are unchanged. A button whose fill differs per breakpoint is inverted by the rule of the
  tier whose class applies (`cmsc-btn--md-*`, `cmsc-btn--lg-*`).
- Contrast findings are `buttons.hoverStyle.invert/colors.{primaryHover,secondaryHover}/schemes.<scheme>.background`.

## Buttons: disabled

- `.cmsc-btn:disabled` and `.cmsc-btn[aria-busy='true']` keep their resting colours on hover, under
  both hover styles.
