# Contract: one resolver for a page's robots, canonical and language alternates

Owner: `seo` for the directives; the pure resolver lives in `@endora-commerce/contracts` so that the
reference storefront and any custom storefront apply the same table. Contract-surface rules:
`specs/conventions/contract-surface.md`. Everything here is an **addition**; with no directive stored,
every output equals today's (FR-013, SC-002).

## 1. Inputs, by layer

| Layer | Input | Owner | Where it comes from |
| --- | --- | --- | --- |
| **D** channel | *Default robots* (`seo.default_robots`) | `seo` | middleware → `X-Robots-Tag` + one layout `<meta name="robots">` (`specs/144-seo-search-engine-robots/`); unchanged |
| **R** route | route-declared `noindex` | storefront route | `/search` (217 OQ-13), `/catalog?q=…` (218 FR-075) |
| **E** landing | empty landing version | `filter_landing_pages` | 218 FR-023 |
| **F** listing | filter threshold `noindex` | `seo` | 218 FR-070 (`listingIsNoindex`) |
| **P** page | robots directive at (channel, language) | `seo` | this feature: scope walk of the stored token |
| **C** page | canonical override state at (channel, language): `none` (inherit or *this page*), `active`, `inactive` | `seo` | this feature: §4 |
| **S** state | the state's own canonical and alternates | route | bare category/product/CMS path (today), landing bare path (218 FR-018), page N (spec 221) |

**D is a layer, not a row input** (ruling OQ-2): it is applied to every response by the
middleware as today, never removes or adds a canonical or alternate, and a crawler applies the most
restrictive of D and the page's own meta. P can only restrict (spec constraint C-2): *Index, follow* is "no page-level
directive" and never loosens D, R, E or F.

## 2. The rule in one sentence

**A page-level `noindex` (R, E, F or P) wins and carries no canonical and no alternates; otherwise an
active canonical override wins and carries the target's address and no alternates; otherwise the
state's own canonical with its own alternates minus the excluded language versions. P's `nofollow`
adds `nofollow` in every case. D is added on top by the middleware.**

Excluded language versions of an entity on a channel = the languages L where, at (channel, L),
P is `noindex` or C is `active` — **P and C only**; R, E and F never exclude a version. They are
omitted from every sibling's alternates; `x-default` is omitted when the channel's default language is
excluded (spec constraint C-1); alternates are omitted when nothing but
`x-default` would remain.

## 3. Decision table — every combination

Notation: `own` = S's canonical; `own − X` = S's alternates minus excluded versions (§2); `T` = the
override target's bare address in the page's language; `—` = none. "Meta" is the page's own
`<meta name="robots">`; nothing is emitted for index + follow (as today).

### 3a. Category listing states (all four page-level inputs apply)

| # | P index | P follow | F | C | Meta | Canonical | Alternates |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | no | yes | no | none | `noindex, follow` | — | — |
| 2 | no | yes | no | active | `noindex, follow` | — | — |
| 3 | no | yes | no | inactive | `noindex, follow` | — | — |
| 4 | no | yes | yes | none | `noindex, follow` | — | — |
| 5 | no | yes | yes | active | `noindex, follow` | — | — |
| 6 | no | yes | yes | inactive | `noindex, follow` | — | — |
| 7 | no | no | no | none | `noindex, nofollow` | — | — |
| 8 | no | no | no | active | `noindex, nofollow` | — | — |
| 9 | no | no | no | inactive | `noindex, nofollow` | — | — |
| 10 | no | no | yes | none | `noindex, nofollow` | — | — |
| 11 | no | no | yes | active | `noindex, nofollow` | — | — |
| 12 | no | no | yes | inactive | `noindex, nofollow` | — | — |
| 13 | yes | yes | yes | none | `noindex, follow` | — | — |
| 14 | yes | yes | yes | active | `noindex, follow` | — | — |
| 15 | yes | yes | yes | inactive | `noindex, follow` | — | — |
| 16 | yes | no | yes | none | `noindex, nofollow` | — | — |
| 17 | yes | no | yes | active | `noindex, nofollow` | — | — |
| 18 | yes | no | yes | inactive | `noindex, nofollow` | — | — |
| 19 | yes | yes | no | none | (none) | `own` | `own − X` |
| 20 | yes | yes | no | active | (none) | `T` | — |
| 21 | yes | yes | no | inactive | (none) | `own` | `own − X` |
| 22 | yes | no | no | none | `nofollow` | `own` | `own − X` |
| 23 | yes | no | no | active | `nofollow` | `T` | — |
| 24 | yes | no | no | inactive | `nofollow` | `own` | `own − X` |

Every state of a category's listing — sort, page size, view, cursor, filters, page number — reads this
table with the **category's** P and C (FR-015). `own` for page N is spec 221's
(`specs/221-numbered-pagination/` FR-020 – FR-022): page N ≥ 2 of a canonical state is its own canonical,
`<listing address>?page=N`, at another page size the bare listing address, and in both cases with **no
alternates and no `x-default`**; with C active, `T` replaces it for every state, page N included. This
is the one rule for spec 221: *a category's own `noindex` or active canonical decides for every page
number; otherwise page N follows spec 221.*

### 3b. Product and CMS pages (F is always "no")

Rows 1 – 3, 7 – 9 and 19 – 24 of 3a, read with F = no. The home page `/` is not an entity here
(spec FR-018): it is row 19 with `directives: null`, whether or not a CMS page is chosen as home.

### 3c. Surfaces with no entity (P and C never apply)

| Surface | Condition | Meta | Canonical | Alternates |
| --- | --- | --- | --- | --- |
| `/search` | any (R) | `noindex, follow` | — | — |
| `/catalog` | `q` non-blank (R) | `noindex, follow` | — | — |
| `/catalog` | F | `noindex, follow` | — | — |
| `/catalog` | otherwise | (none) | `own` | `own` |
| `/` (home) | any | (none) | `own` | `own` |
| landing page (218) | empty version (E), any page | `noindex, follow` | — | — |
| landing page (218) | page 1 | (none) | bare landing address | 218 FR-012 |
| landing page (218) | page N ≥ 2 of a numbered listing (221) | (none) | `own`: `<landing address>?page=N` (221 FR-020), the bare landing address at another page size (FR-021) | — (221 FR-022) |

**Landing page N ≥ 2 keeps its own canonical** (`specs/221-numbered-pagination/` FR-020 – FR-022,
FR-026; owner ruling 2026-12-22). The first version of this table read every landing state as "bare
landing address", which was spec 218 ruling OQ-3's rule for pagination states. Spec 221 supersedes it
for page N ≥ 2 of a canonical state: such a page is self-canonical at `?page=N` and carries no
alternates, so the resolver receives that as S and changes nothing (P and C never apply to a landing
page, FR-017). **For spec 218** this means FR-018 ("a landing page's canonical MUST be its bare
address") holds for page 1 and for every state that is not a canonical page N, and FR-012's alternates
("for every language in which the page is served", `x-default`) hold for page 1 only; spec 221 FR-026
amends both and requires 218's spec to carry the pointer. Nothing changes for 218's sitemap entries,
which stay bare (217 FR-018, 221 FR-027). The shared vectors (`seo-page-head.vectors.ts`) carry page 1,
page 3 and page 3 of an empty version.

### 3d. Channel layer D, applied to every row above

| D | Added to the response | Canonical / alternates |
| --- | --- | --- |
| `INDEX, FOLLOW` | nothing | unchanged |
| `NOINDEX, FOLLOW` | `noindex` | unchanged |
| `INDEX, NOFOLLOW` | `nofollow` | unchanged |
| `NOINDEX, NOFOLLOW` | `noindex, nofollow` | unchanged |

A channel whose D starts `NOINDEX` advertises no sitemap at all (217 FR-025), so §5 never runs for it.

## 4. Canonical override state C at (page X, channel, language L)

Computed by `seo`, one hop, no recursion:

1. Walk X's rows (product: C×L → C → G; category / CMS page: the L row) for the first non-null
   canonical. None, or *this page* ⇒ **none**.
2. **Identity target** T(type, id): *inactive* with reason
   - `target_missing` — T does not exist;
   - `target_unavailable` — T is not reachable by an anonymous visitor on the channel in L (products:
     member, on, in window, anonymous audience; categories: `catalogCategoryReadPort.reachableStorefrontPaths`
     with `memberOnly`, which follows the #2680 decision; CMS pages: `cmsPageReadPort.findStorefrontLinks`);
   - `target_self` — T is X;
   - `target_noindex` — T's own walked robots at (channel, L) is `noindex`;
   - `target_canonicalised` — T's own walked canonical at (channel, L) is an identity or path target
     as **stored** (whether T's override is itself active is never asked — one hop);
   - `target_redirected` — T's address in L is a source of a public URL redirect rule
     (`urlRedirectMapPort.redirectSources`, asked only when `url_redirects` is effectively present).
   Otherwise **active**, with T's address in L built by its owner's helper (`productPath`,
   `categoryPath`; a CMS page's link path). When T is the CMS page chosen as home
   (`homepage_cms_page_slug`, read through `settingsReadPort`, which `seo` already resolves), its
   address is the home address in L (`storefrontPagePath({ path: '/', … })`) and its own directives
   are not consulted (spec FR-018).
3. **Path target** p, stored as written with its prefix, never rewritten (ruling OQ-1). The language it
   denotes on the request's channel is the channel URL language whose prefix p starts with, else the
   channel's default language (`channelUrlLanguages`, `specs/167-storefront-locale-path/`).
   1. *Inactive* with `target_language` when that language is not L (a key is valid only in its own
      language; another language's spelling would be a key redirect that the redirect filter cannot
      see).
   2. **Page address lookup** (ruling OQ-1): ask every registered `SitemapSource` that has
      `seoEntityType` and `entitiesAtPaths` (`sitemap-indexability.md` §1) for (L, p without its prefix)
      on the channel — one call per source per evaluation batch, never per page.
      - `live` for entity T ⇒ evaluate **exactly as the identity target T** of step 2 (every reason,
        `target_self` when T is X, the home rule included), and report `target: { entityType, entityId }`
        on the status. The address emitted is T's own address in L, as for an identity target: the
        lookup forgives letter case and repeated or trailing slashes, and p as typed could be an
        address the storefront redirects. The stored value stays as typed.
      - `former` for entity T ⇒ *inactive*, `target_redirected` (the owner's key redirect answers
        it), with `target` reported.
      - no answer ⇒ item 3.
   3. Any other path: *inactive* with `target_self` when p equals X's own address in L, or
      `target_redirected` when a public URL redirect rule has p as its source (asked with p's raw path,
      L and p without its prefix; only when `url_redirects` is present); otherwise **active**,
      `verified: false`, `target: null`.

   The lookup is evaluated per (channel, L) at every evaluation — the storefront read, the admin
   status, the sitemap step — so the same stored path may be T on one channel and unverified on
   another, and a path no page held when it was saved becomes T from the first evaluation after T
   takes it. Staleness is bounded as for identity targets (`sitemap-indexability.md` §3; the storefront
   keeps an answer 300 s).

## 5. Sitemap (spec 217 step 4)

Entry (X, L) is dropped exactly when L is an excluded version of X on the channel (§2). Because
spec 217's step 6 writes alternates only over surviving entries, a dropped entry is never an alternate.
`xDefaultPath` is set to `null` when the entry of `channel.defaultLanguage` is dropped (constraint C-1). R, E and F
do not apply: no listed address carries a query (217 FR-018), and landing pages are not entities here.

## 6. The pure resolver (`packages/contracts/src/seo-page-head.ts`, no Zod use)

```ts
export interface PageHeadDirectives {
  /** P at the request's (channel, language); `null` = no page-level directive. */
  readonly robots: { readonly index: boolean; readonly follow: boolean } | null;
  /** The active override target's bare address in the request's language; `null` = none/inactive. */
  readonly canonicalPath: string | null;
  /** Excluded language versions of the entity on the channel (language codes). */
  readonly excludedLanguages: readonly string[];
  /** The channel's default language, for `x-default`. */
  readonly defaultLanguage: string;
}

export interface PageHeadInput {
  /** S: the state's own canonical and alternates (keys: language codes and `x-default`). */
  readonly own: { readonly canonical: string; readonly languages?: Readonly<Record<string, string>> };
  readonly routeNoindex?: boolean;   // R
  readonly emptyLanding?: boolean;   // E
  readonly listingNoindex?: boolean; // F — `listingIsNoindex(...)` of spec 218
  /** P and C; `null` when `seo` is off, the backend is older, or the surface has no entity. */
  readonly directives: PageHeadDirectives | null;
}

export interface PageHead {
  /** The page's own meta; `null` = emit none (index, follow). Never `index: true` with a restriction source. */
  readonly robots: { readonly index: boolean; readonly follow: boolean } | null;
  readonly canonical: string | null;
  readonly languages: Readonly<Record<string, string>> | null;
}

/** §2 / §3. Total, pure, deterministic; held by the shared vectors. */
export function resolvePageHead(input: PageHeadInput): PageHead;
```

No separate alternates-filter export: the storefront is the only consumer and calls
`resolvePageHead`; the sitemap step filters `SitemapEntry` lists, not a head's record.

Shared vectors `packages/contracts/src/seo-page-head.vectors.ts`: the 24 rows of 3a, the rows of 3c,
alternates filtering (one excluded, the default excluded, all but one excluded, none excluded =
identity), `directives: null` = identity with today's head. Run by the contracts tests and by the
storefront's head tests (`storefront/lib/seo/page-head.test.ts`).
