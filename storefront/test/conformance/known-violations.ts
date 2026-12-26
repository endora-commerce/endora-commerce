import type { KnownViolation } from './assertions';

/**
 * The accessibility violations this storefront is known to carry
 * (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-043;
 * `contracts/accessibility-floor.md` §5).
 *
 * **Two-way, and it arrives from a baseline sweep rather than empty.** Nobody
 * had run axe over this storefront before Phase 4, so an empty ledger asserted
 * on day one would have been a claim nobody measured. Every entry below was
 * produced by a real run against a booted, seeded platform, and the numbers in
 * `specs/098-storefront-ssr-seo-a11y-suite/tasks.md` T407 are what that run
 * found — not what the contract estimated.
 *
 * ## The key
 *
 * `(route pattern, axe rule id, element signature)`. The **pattern**, never the
 * URL: `/p/pump-01` is one product of a seeded catalogue and the violation is a
 * property of the product page, so keying on the URL would strand every entry
 * the first time the seed produced a different slug. And the element's own
 * signature rather than axe's CSS path, for the reason `describeElement` gives
 * in full — the path is not stable enough between two runs of one build to key
 * a two-way ledger on, measured.
 *
 * ## Both directions fail
 *
 * A `serious` or `critical` violation this file does not name fails the run.
 * An entry that no longer describes a violation **on a page the run measured**
 * fails as stale — which is how a repair proves itself, and why `repairedBy`
 * names a change rather than an intention. An entry over a page the run could
 * not fetch is neither: it was not measured, and calling it stale would strand
 * it the first time an unrelated route broke.
 *
 * `moderate` and `minor` findings are reported on every run and do not fail
 * (FR-042); they are not ledgered, because a ledger of things that cannot fail
 * is a list nobody reads.
 *
 * ## What the baseline sweep found, 2026-09-04
 *
 * **67 violations at `serious` or above, over eight representative pages, in
 * three rules** — and the number is worth less than its shape. `moderate` and
 * `minor`: **zero**.
 *
 * | rule | impact | sites |
 * | --- | --- | --- |
 * | `color-contrast` | serious | 53 |
 * | `aria-allowed-attr` | critical | 8 |
 * | `target-size` | serious | 6 |
 *
 * **Nearly all of the 53 are one token.** `text-subtle` renders `#a1a1aa`,
 * which against white is **2.56:1** where the floor is 4.5:1, and it is the
 * foreground of every facet count, every facet label, every product card's
 * price meta row, the header tagline and a listing's result count. Darkening
 * that one token retires most of this ledger in one commit. The remaining
 * contrast pair is the footer's `#71717a` on `#18181b` — 3.66:1 — which is a
 * second token on a second surface.
 *
 * The `aria-allowed-attr` eight are **one component**: the header search input
 * carries `aria-expanded` while its implicit role is `searchbox`, where that
 * attribute is not allowed, so it appears once per page. The `target-size` six
 * are the breadcrumb links, 16px tall against WCAG 2.2's 24px minimum.
 *
 * So: **67 sites, four causes, and three of the four are a one-line change.**
 * That is the finding, and it is why the ledger is a list of sites rather than
 * a list of problems — a site is what a repair has to make disappear, and a
 * repair that only *looks* right leaves its entry standing.
 *
 * None of it was visible to anything in this repository before this run:
 * `.lighthouserc.js` carried `color-contrast: 'warn'` and had had no runner
 * since `5b0bfb5dd`.
 *
 * ## The three CMS entries were re-keyed, not re-measured
 *
 * `specs/105-cms-root-page-urls/` gave a CMS page one address: the route type
 * that served it moved from `/cms/[...slug]` to `/[...slug]`, and the page
 * component moved with it unchanged. The three entries that were keyed on the
 * old pattern are the header search input, the header tagline and the footer
 * legal line — page chrome, which every route in this table carries — so they
 * are the same three sites under the pattern that now serves them. The page
 * count is unmoved at eight: the tree declared nine route types and excused one
 * for having no subject, and it now declares eight and excuses none.
 *
 * ## Those three chrome sites were repaired, not re-keyed (issue #2781)
 *
 * The header search input is now a combobox that names its listbox and its
 * active option, the header tagline is painted `text-muted`, and the footer's
 * legal line is painted `#a1a1aa` on its `#18181b` surface. Their 24 entries,
 * one per site per route, are gone. `text-subtle` itself is unchanged, so the
 * facet, price-caption and result-count sites stay ledgered.
 *
 * ## The ten facet counts on `/c/[slug]` were retired as stale (issue #2781)
 *
 * After #1380 a category's facet counts are single digits, and axe reports
 * their contrast as `incomplete` rather than as a violation, so the ten entries
 * keyed `span.font-mono.text-[11px].text-subtle` on `/c/[slug]` matched nothing
 * and the run reported each of them as stale. The same spans on `/catalog`
 * still match and stay. The token itself is #2835.
 *
 * ## The remaining contrast entries went with the token (issue #2835)
 *
 * `--ink-400`, which `text-subtle` reads, was darkened from `#a1a1aa` to
 * `#6e6e77` in the light scope. The entries it held — price captions, price
 * suffixes, facet counts and the result count — are gone, so what is left here
 * is the breadcrumb links' `target-size`.
 *
 * ## The filter landing page came with the same trail (issue #2977)
 *
 * `/c/[slug]/[landing]` is measured since the demo shop has such a page. It draws the breadcrumb trail
 * of `/c/[slug]`, so it has that page's finding and no other.
 */
export const KNOWN_ACCESSIBILITY_VIOLATIONS: readonly KnownViolation[] = [
  {
    route: '/catalog',
    rule: 'target-size',
    target: 'a',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
  {
    route: '/c/[slug]',
    rule: 'target-size',
    target: 'a',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
  {
    route: '/c/[slug]',
    rule: 'target-size',
    target: 'a#2',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
  {
    route: '/c/[slug]/[landing]',
    rule: 'target-size',
    target: 'a',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
  {
    route: '/c/[slug]/[landing]',
    rule: 'target-size',
    target: 'a#2',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
  {
    route: '/c/[slug]/[landing]',
    rule: 'target-size',
    target: 'a#3',
    impact: 'serious',
    reason: 'a breadcrumb link: 16px tall with 18px of safe clickable space, against the 24px minimum target size WCAG 2.2 adds (2.5.8)',
    repairedBy: 'the breadcrumb trail giving its links vertical padding, or its row more line height',
  },
];
