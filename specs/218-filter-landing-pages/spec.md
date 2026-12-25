# Feature Specification: Filter landing pages — indexable filter combinations per sales channel and language

**Feature Branch**: `feat/218-filter-landing-pages`
**Created**: 2026-12-17
**Status**: owner rulings recorded 2026-12-17 (§ *Owner rulings*), made on the owner's behalf; the
owner asked for breaking changes to be made now. Ruling OQ-2 moved the filtered-listing robots rule out
of this feature's module into the SEO module (FR-070 – FR-075); rulings A and B (same day) drop the
language alternates beside that `noindex` and widen the threshold to the `/catalog` listing; ruling C
makes search `noindex` structural — `/search` is spec 217's (its ruling OQ-13), and `/catalog?q=…`
follows it by route declaration, with no setting. Tasks that implement a ruling keep their `[OQ-n]` /
`[R-A]` / `[R-B]` / `[R-C]` tag for traceability; none is blocked.
**Input**: GitHub issue #2668 ("Indexable filter-combination landing pages"). Related:
#2666 → `specs/213-url-redirects/` (automatic redirects when an address changes; the redirect-rule
read port, amended by issue #2682 with `rulesAtSources`), #2670 → `specs/214-category-url-keys/`
(category addresses per sales channel × language; PR #2679), #2667 → `specs/217-sitemap-index/`
(the sitemap source registry; PR #2696), #2673 → `specs/216-seo-metadata-import-export/`, #2689
(per-page robots `noindex`, future), #2698 (stable numbered pagination with self-canonical pages,
follow-up of ruling OQ-3), #2682 (spec 213 amendment: `rulesAtSources` and
`UrlAddressSource.changedIds`).

## Context

A category listing canonicalises every filter, sort and pagination state to the bare category
address (`storefront/app/(catalog)/c/[slug]/page.tsx`; `specs/098-storefront-ssr-seo-a11y-suite/`
FR-010/FR-012, cited as provenance). That protects the shop from faceted-navigation duplicates, but
it makes it impossible to rank for high-demand combinations — "wiertarki Bosch", "buty damskie
rozmiar 38", "kable 3x2,5 mm²". Filters are query parameters (`?filter[attr.brand]=bosch`), the
canonical always points at the category, and filtered states are never in a sitemap. There is no way
to give a combination its own address, title, heading, description, content or canonical.

Platforms that do SEO well let the merchant **pick** which combinations get their own indexable page
and keep the rest out of the index. Shops migrating from Magento arrive with such pages already
built (layered-navigation SEO extensions), and expect to import them.

This feature lets an operator define **filter landing pages**: a category on a sales channel plus a
fixed set of filter values, with an address and content per language. Each one is a real, indexable
page; every other combination keeps canonicalising to its category.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A chosen filter combination is a page of its own (Priority: P1)

An operator of a Polish and English shop creates a landing page on the *Retail* channel for the
category *Wiertarki* with the filter *Brand = Bosch*. In Polish it lives at `/c/wiertarki/bosch`
with the heading "Wiertarki Bosch", its own title, meta description and an introduction above the
products; in English at `/en/c/drills/bosch-drills`. A search engine finds both addresses, each
declaring itself canonical and the other as its language alternate.

**Why this priority**: it is the issue; without it nothing else has a purpose.

**Independent Test**: create one landing page with two languages, open both addresses anonymously,
read the status, the listing, the heading, the content and the page head.

**Acceptance Scenarios**:

1. **Given** the landing page above, **When** an anonymous visitor opens `/c/wiertarki/bosch` on
   *Retail*, **Then** the answer is `200`, the listing shows exactly the products the category page
   shows with *Brand = Bosch* selected, the heading is "Wiertarki Bosch", the operator's
   introduction is above the products and the footer content below them.
2. **Given** the same page, **When** its head is read, **Then** the title and meta description are
   the operator's, the canonical is the page's own address, the robots directive allows indexing
   (unless the channel's default robots forbids it), and the language alternates are
   `/c/wiertarki/bosch` (Polish), `/en/c/drills/bosch-drills` (English) and `x-default`
   `/c/wiertarki/bosch`.
3. **Given** the landing page has no English version, **When** `/en/c/drills/bosch-drills` (or any
   English slug) is requested, **Then** the answer is "not found", and the Polish page declares no
   English alternate.
4. **Given** the category's English address changes from `drills` to `power-drills` (spec 214),
   **When** the English landing page is requested at its new address `/en/c/power-drills/bosch-drills`,
   **Then** it answers `200`, and every link, alternate and sitemap entry uses the new address.
5. **Given** a visitor requests `/c/wiertarki/BOSCH` or `/c/wiertarki/bosch/`, **Then** the answer
   is one permanent redirect to `/c/wiertarki/bosch`.
6. **Given** a visitor requests the English slug under the Polish language
   (`/c/wiertarki/bosch-drills`), **Then** the answer is one temporary redirect to the Polish page's
   address — a slug of another language is never served under this one (the category rule of
   spec 214).
7. **Given** a request names a category key that is a current but not the effective key in that
   language (`/en/c/wiertarki/bosch-drills`, spec 214 resolve step 2), **Then** the answer is one
   permanent redirect to `/en/c/drills/bosch-drills` — never two hops.
8. **Given** the landing page is switched inactive, or its category becomes unreachable on the
   channel (inactive, under an inactive parent, deleted), **When** its address is requested,
   **Then** the answer is "not found".
9. **Given** a visitor on the landing page adds a second filter or changes the sort order, **Then**
   adding a filter takes them to the category's ordinary filtered listing (or to another landing
   page whose filters then match exactly, Story 2), and a sort, page size, view or next page stays
   on the landing page's address with the canonical still the landing page's bare address, without
   any query parameter *(ruling OQ-5)*.
10. **Given** the landing page's filters hold two or more values (*Brand = Bosch* and *Voltage =
   18 V*), **When** its head is read, **Then** it is indexable with its self canonical — the SEO
   module's filtered-listing rule (Story 3) applies to category listings, never to a landing page.
11. **Given** no product of the landing page's listing is visible to an anonymous visitor on the
   channel in English (restricted, outside its window, or off in that language), **When**
   `/en/c/drills/bosch-drills` is requested, **Then** it answers `200` with its content and an empty
   listing, its robots directive is `noindex, follow` with no canonical and no language alternates,
   the Polish page (whose listing is not empty) declares no English alternate, and the sitemap does
   not list the English address (FR-023).

---

### User Story 2 — Internal links consolidate on the clean address (Priority: P1)

A visitor on *Wiertarki* ticks *Bosch* in the filter panel and submits. Because a landing page
exists for exactly that state, they land on `/c/wiertarki/bosch` instead of
`/c/wiertarki?filter[attr.brand]=bosch`. Every link the listing renders to that state — the
active-filter chips, "clear", and a "popular selections" list on the category page — points at the
clean address. Search engines see one address per chosen combination.

**Why this priority**: two addresses for one page split the ranking signal the feature exists to
build.

**Independent Test**: with one landing page defined, submit the matching filter state from the
category page, follow each chip and clear link from neighbouring states, and request the query
form directly.

**Acceptance Scenarios**:

1. **Given** a landing page for *Wiertarki* + *Brand = Bosch*, **When** a visitor requests
   `/c/wiertarki?filter[attr.brand]=bosch`, **Then** the answer is one permanent redirect to
   `/c/wiertarki/bosch` *(ruling OQ-5)*.
2. **Given** the same, **When** the request also carries `sort`, `limit`, `view`, `cursor` or
   tracking parameters (`utm_*`, `gclid`, …), **Then** the redirect carries them over unchanged, and
   the page it lands on declares its bare clean address — `/c/wiertarki/bosch`, without those
   parameters — as its canonical *(ruling OQ-5)*.
3. **Given** a state that differs in any filter — an extra value, another attribute, a price bound —
   **When** it is requested, **Then** it is served as today (no redirect).
4. **Given** the filter values arrive in another order or repeated
   (`?filter[attr.brand]=bosch&filter[attr.brand]=bosch`), **Then** the state is compared as a set
   and still redirects.
5. **Given** a visitor on `/c/wiertarki?filter[attr.brand]=bosch&filter[attr.voltage]=18v`, **When**
   the "remove 18 V" chip is rendered, **Then** its link is `/c/wiertarki/bosch`.
6. **Given** a category with landing pages, **When** its page is rendered in a language, **Then** a
   "popular selections" list links the active landing pages of that category that have a version in
   that language and list a product (FR-016), by heading; a category without any renders no list.
7. **Given** a landing page that has no version in the visitor's language, **When** the matching
   query state is requested in that language, **Then** it is served as today (no redirect).
8. **Given** the landing page is inactive, **Then** nothing redirects or links to it.

---

### User Story 3 — Every other combination, and every search result, stays out of the index (Priority: P1)

A shop with 40 filterable attributes produces millions of filter states, and every phrase a visitor
types produces another results page. Only the operator's landing pages are meant to be indexed; every
other filter state keeps pointing at its listing, states with two or more active filters tell search
engines not to index them while still following their links, and search results are never indexed.

The filter threshold is the SEO module's listing policy, not part of the landing-pages module *(ruling
OQ-2)*: it applies whether landing pages are on, off or never installed, and only the SEO module being
off withdraws it. It covers category listings (`/c/<key>`) and the catalogue listing (`/catalog`)
*(ruling B)*. Search results are not a setting *(ruling C)*: the search page (`/search`) declares
`noindex` in every state itself (spec 217, ruling OQ-13), and the catalogue listing with a query
(`/catalog?q=…`), which shows the same results, declares the same.

**Why this priority**: the issue's second point; defining a few landing pages must not invite
crawlers into the rest of the facet space.

**Independent Test**: read the head of a category page and of `/catalog` with zero, one, two and
three active filters and of `/catalog` with a query, under each setting value, with the SEO module on
and off, and with the landing-pages module on and off.

**Acceptance Scenarios**:

1. **Given** no landing page matches, **When** a category page with zero or one active filter value,
   any sort or a cursor is rendered, **Then** its canonical is the category's own address (as today)
   and its robots directive is unchanged.
2. **Given** the SEO setting "Do not index filtered listings" is "Two or more filters" (the default,
   *ruling OQ-2*), **When** a category page with two or more active filter values (a price bound
   counts as one) is rendered, **Then** its robots directive is `noindex, follow` and it carries **no
   canonical link and no language alternates** — never a `noindex` beside a canonical to the category
   *(ruling OQ-2, condition a; ruling A)*.
3. **Given** the setting is "Never", **Then** no category or catalogue page's robots directive,
   canonical or alternates change because of its filters.
4. **Given** the channel's default robots already forbids indexing, **Then** the stricter directive
   wins on every page (the SEO rule "it only adds restrictions").
5. **Given** sort, page size, view and the cursor, **Then** they never count as filters.
6. **Given** page 2 or later of a category, catalogue or landing page (a request carrying a cursor),
   **When** its head is read, **Then** the robots directive is what that page's filter state gives,
   and the canonical is the first page's address *(ruling OQ-3)* — unless the state carries the
   listing `noindex`, in which case there is no canonical and no alternates.
7. **Given** the landing-pages module is switched off or was never installed, **Then** every scenario
   of this story holds unchanged *(ruling OQ-2, condition b)*.
8. **Given** the SEO module is switched off, **Then** no category or catalogue state without a query
   carries the filter-threshold `noindex`; each canonicalises to its listing, as before this feature.
   `/catalog?q=…` keeps its `noindex` (scenario 11).
9. **Given** the admin in Polish, **When** the operator opens the SEO settings, **Then** the setting
   and its choices are labelled in Polish, and can be set for all channels and per channel; there is
   no setting for search results *(ruling C)*.
10. **Given** "Two or more filters", **When** `/catalog` with two or more active filter values is
    rendered, **Then** it is `noindex, follow` with no canonical and no alternates; with zero or one it
    keeps its canonical to `/catalog` — the same rule as a category, by the same code *(ruling B)*.
11. **Given** `/catalog?q=drill` is rendered — with or without filters, sort or a cursor, whatever
    the filter setting, with the SEO module on or off — **Then** its robots directive is `noindex,
    follow` and it carries no canonical and no language alternates, exactly as the search page with
    the same query *(ruling C)*. `/catalog` with an empty or blank `q` is an ordinary catalogue state.
12. **Given** the search page, bare or with a query, **Then** its head is spec 217's (ruling OQ-13:
    `noindex, follow`, no canonical, no alternates, declared by the route); this feature changes
    nothing on that page.

---

### User Story 4 — Landing pages are in the channel's sitemap (Priority: P1)

Each active landing page appears in its sales channel's sitemap, in every language it has, with its
language alternates — the same set its head declares.

**Why this priority**: the issue's point 1; a page nobody advertises is found late.

**Independent Test**: on a channel with landing pages in two languages, fetch the sitemap index,
follow the landing-page file, compare its entries and alternates with the pages' heads.

**Acceptance Scenarios**:

1. **Given** active landing pages on *Retail*, **When** the channel's sitemap index is fetched,
   **Then** it names a landing-page file listing each page once per language it has, with
   alternates equal to the page head's, and a last-modified time equal to the time the page's
   content last changed.
2. **Given** an inactive landing page, one whose category the categories file does not list
   (unreachable, or not a member of the channel), one without a version in a language, one whose
   listing in a language is empty for an anonymous visitor (FR-023), or one whose
   address a URL redirect rule served to everyone redirects, **Then** that address is not listed.
3. **Given** a landing page is created, edited, deactivated or deleted, or its category's address
   changes, **Then** the sitemap reflects it within the sitemap's freshness bound (spec 217).
6. **Given** an **ancestor** of a landing page's category is deactivated or the category is moved
   under an inactive parent, **Then** the landing page leaves the sitemap within the sitemap's
   freshness bound — not only at its periodic reconcile — and its address answers "not found"
   (FR-022).
4. **Given** a channel with no active landing page, **Then** the index names no landing-page file.
5. **Given** the landing-pages module is switched off, **Then** the index names no landing-page file
   from the next request, and every other file is unchanged.

---

### User Story 5 — The operator manages landing pages in the admin (Priority: P1)

The operator opens **Catalogue → Filter landing pages** (or "landing pages" under ⌘K), filters the
list by channel and category, creates a page by picking a channel, a category and filter values
from the category's filterable attributes, and fills, per language, the address, title, meta
description, heading, introduction and footer content. The editor shows the resulting address per
language, how many products match now, and warnings before saving.

**Why this priority**: without an editor the feature is unusable.

**Independent Test**: create, edit, deactivate and delete a landing page with a role holding only the
landing-pages write permission and catalogue read; open the audit log.

**Acceptance Scenarios**:

1. **Given** the operator picks *Retail*, *Wiertarki* and *Brand = Bosch*, **When** they fill the
   Polish version and save, **Then** the page exists, the list shows it with its address per
   language, and one audit entry records the creation with its values.
2. **Given** another landing page already has the same channel, category and filter values,
   **When** the operator saves, **Then** the save is refused and names that page.
3. **Given** a slug another landing page of the same category and language holds, **When** saved,
   **Then** it is refused and names the holder; a slug outside the address grammar (lower-case words
   joined by hyphens, at most 160 characters) is refused with the rule stated.
4. **Given** URL redirects is on and a rule's source is the page's address in a language, **When**
   the operator saves, **Then** the editor asks for explicit confirmation, naming the rule and what
   will happen (an "always" rule keeps redirecting so the page is unreachable there; an "only when
   not found" rule stops applying); with URL redirects off or absent, no question is asked.
5. **Given** the operator changes a slug, **When** they save, **Then** the editor says the old
   address will redirect to the new one while URL redirects is on, and that it will answer "not
   found" otherwise.
6. **Given** a filter value whose attribute is no longer filterable, or which no longer exists,
   **When** the list is opened, **Then** the page is flagged "needs attention" and is not served
   until fixed.
7. **Given** a role with read but not write, **Then** the list and editor are read-only.
8. **Given** the admin in Polish, **Then** every label, hint, warning and error is in Polish.
9. **Given** the operator deletes a page, **Then** the confirmation says its addresses will answer
   "not found" and, while URL redirects is on, offers to open a new redirect rule with the address
   filled in.
10. **Given** the filters match exactly as many products as the bare category in a language, **When**
    the editor validates, **Then** it warns that the page would duplicate the category page there;
    with zero matching products it warns that the page will not be indexed or listed (FR-023). Both
    are warnings, never refusals.

---

### User Story 6 — A changed address keeps the old one alive (Priority: P2)

An editor changes a landing page's Polish slug from `bosch` to `wiertarki-bosch`, or the category's
key changes. The old address answers one permanent redirect to the new one — through the URL
redirects module (spec 213), exactly as a category or CMS page move does there.

**Why this priority**: the issue requires it; spec 213 already observes address moves for any
entity type that registers its addresses.

**Independent Test**: with URL redirects on, change a slug, then the category's key; request every
former address in every language.

**Acceptance Scenarios**:

1. **Given** URL redirects is on, **When** a landing page's Polish slug changes from `bosch` to
   `wiertarki-bosch`, **Then** within spec 213's bound `/c/wiertarki/bosch` answers one permanent
   redirect to `/c/wiertarki/wiertarki-bosch`, and no other language gains a rule.
2. **Given** the category's key changes (`wiertarki` → `wiertarki-akumulatorowe`), **Then** each of
   its landing pages' former addresses redirects to its new address, in one hop.
3. **Given** the slug changes twice (`a → b → c`), **Then** `/…/a` and `/…/b` each redirect straight
   to `/…/c`.
4. **Given** URL redirects is off while a slug changes, **Then** the former address answers "not
   found", and switching URL redirects back on creates no rule for that change (spec 213 Story 4
   scenario 6).
5. **Given** a former address is later taken by another landing page, **Then** that page is served.
6. **Given** a landing page whose slug changed from `bosch` to `wiertarki-bosch` is then deactivated
   (or becomes "needs attention", or its category becomes unreachable), **Then** its current address
   answers "not found" and is not reported to URL redirects as live, so URL redirects keeps no rule
   compiled away on its account (FR-032).

---

### User Story 7 — Import and export landing pages (Priority: P2)

An integrator migrating from Magento exports the old shop's layered-navigation landing pages,
converts them to the platform's file, and imports them through the import/export centre. A dry run
first reports, row by row, what would be created or updated and what is refused.

**Why this priority**: the issue's migration case; hundreds of pages cannot be typed in.

**Independent Test**: export, edit, dry-run, apply, export again and compare.

**Acceptance Scenarios**:

1. **Given** landing pages exist, **When** they are exported, **Then** the file holds one row per
   landing page and language *(ruling OQ-8)*, carrying channel, page code, category, filters, active flag,
   slug, title, meta description and heading; the introduction and footer documents are not in the
   file.
2. **Given** that file is imported unchanged, **Then** nothing changes (round trip).
3. **Given** a file with new codes, **When** it is dry-run, **Then** the report lists the pages and
   versions that would be created, updated or left unchanged, and refused rows with their reason
   (unknown channel, language not offered, unknown category, attribute not filterable, unknown value,
   slug outside the grammar, slug taken, duplicate filter set, conflicting values across one page's
   rows, limit reached); nothing is written.
4. **Given** the dry run is applied, **Then** valid rows are written, refused rows are not, and one
   audit entry records the import with its counts.
5. **Given** a row's slug is the source of a URL redirect rule, **Then** it is written with a
   warning naming the rule; an import never stops for it.

---

### User Story 8 — Switching the module off (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the module is switched off, **When** any landing page address is requested, **Then**
   the answer is "not found" — exactly as if the module had never been installed *(ruling OQ-9)*.
2. **Given** it is off, **When** a query state that matched a landing page is requested, **Then** it
   is served as today, with no redirect, no landing links and no "popular selections" list. The SEO
   module's filtered-listing robots rule (Story 3) applies to it exactly as it would with this module
   on — it is not this module's to withdraw *(ruling OQ-2, condition b)*.
3. **Given** it is off, **Then** the admin shows no sidebar entry, ⌘K action or
   import/export entity, its API answers "module disabled", and the sitemap names no landing-page
   file.
4. **Given** it is switched back on, **Then** every landing page and version is as it was,
   and the storefront serves them again within the cache bound.
5. **Given** a slug changed while URL redirects was on and this module is then switched off, **Then**
   the URL redirects rule targeting the landing page resolves to nothing and does not redirect (the
   target is unknown, not deleted), and is not removed.
6. **Given** the operator is about to switch the module off on the platform modules screen, **When**
   they read its description beside the switch, in English or Polish, **Then** it warns that every
   landing page address will answer "not found" while the module is off, and points to retiring them
   through URL redirects first *(ruling OQ-9)*.
7. **Given** an instance upgraded with the module on (the default, *ruling OQ-10*) and no landing page
   defined, **Then** its storefront answers exactly as before the upgrade, as far as this module is
   concerned (the SEO module's filtered-listing rule is a separate change, Story 3).

### Edge Cases

- **The category is deleted**: its landing pages stay, flagged "category deleted", answer "not
  found", and are not listed; the operator deletes them or the module keeps them (nothing is
  deleted on another module's behalf). Spec 213 removes their automatic rules only once the landing
  pages themselves are deleted.
- **The category becomes inactive or unreachable**: the landing pages answer "not found" and are not
  listed until it is reachable again.
- **A filter attribute loses its filterable flag, is deleted, or an option value disappears**: the
  page is "needs attention", answers "not found" and is not listed; it is never served with a silently
  narrower or wider filter.
- **No product matches** (for an anonymous visitor, in a language): the page still answers `200`
  with its content and an empty listing, but declares `noindex, follow` without canonical or
  alternates and is not listed (FR-023); the editor and list show "no products match now" so the
  operator can decide.
- **The category key and a landing slug collide with another category's key**: impossible to
  confuse — a landing address always has two segments under `/c/`, a category address one.
- **A slug equal to a reserved storefront word** (`cart`, …): allowed; it is never a first path
  segment.
- **A language removed from the channel**: its versions stay, are shown as "no longer applies", and
  are not served or listed.
- **A sales channel deactivated or deleted**: its landing pages stay and do nothing; the list shows
  them as "channel unavailable", where they can be deleted.
- **Two landing pages whose filter sets differ only in value order**: the same set; the second is
  refused.
- **A landing page whose filter set equals the bare category** (no filter): refused — it would
  duplicate the category page.
- **A visitor's state that is a superset of a landing page's filters**: served as an ordinary
  filtered listing (canonical to the category), never redirected to the landing page.
- **A request with `filter[...]` parameters on the landing page address itself**: treated as the
  landing state plus those values; if that equals the landing state exactly it is served at the
  landing address with the parameters ignored for the canonical, otherwise it redirects to the
  category's query form of the combined state (one hop).
- **The per-channel limit** (20 000 landing pages): a save or import beyond it is refused with the
  limit named.
- **A cached redirect from the query form after the landing page is deactivated, or after the module
  is switched off**: the permanent redirect is never storable for longer than one hour, so for at most
  that long a browser may still go to the clean address and receive "not found"; documented with the
  off-state (ruling OQ-9).
- **A landing page with two or more filter values**: indexable with its self canonical; the SEO
  module's filtered-listing rule concerns category listing states, never a landing address.
- **A closed channel** (anonymous access off): landing pages answer the sign-in redirect like every
  other catalogue page, and the sitemap lists nothing (spec 217 FR-025).
- **A headless or custom storefront** that does not implement the landing route: the addresses
  answer "not found" there; the upgrade note says what to add.

## Requirements *(mandatory)*

### Functional Requirements

**Landing pages**

- **FR-001**: The system MUST let an operator create, edit, activate/deactivate and delete filter
  landing pages. A landing page has a sales channel and a category (both fixed once created), a code
  unique per channel, a set of filter values, an active flag, and one version per channel language
  it is offered in.
- **FR-002**: A landing page's filter set MUST hold between 1 and 8 values over at most 4 attributes,
  each attribute filterable and value-based (an option of the attribute, or a boolean), compared as a
  set; brand is an attribute like any other, and a price range is not part of a landing page
  *(ruling OQ-4)*.
- **FR-003**: Two landing pages of one channel MUST NOT have the same category and filter set.
- **FR-004**: A version MUST have a slug, a title, a heading, and MAY have a meta description, an
  introduction and a footer content *(ruling OQ-6)*. The slug MUST be lower-case words joined by hyphens,
  at most 160 characters, compared after normalisation (lower case, NFC), and unique among the
  versions of one category, channel and language *(ruling OQ-1)*.
- **FR-005**: A channel MUST hold at most 20 000 landing pages.

**Storefront**

- **FR-010**: A version MUST be served at the category's effective address in that language followed
  by its slug — `/<language prefix>/c/<category key>/<slug>` *(ruling OQ-1)* — while the page is active,
  its filters valid, its category reachable on the channel, and the language offered by the channel;
  otherwise the address MUST answer "not found".
- **FR-011**: The served page MUST list exactly the products the category listing shows with the
  page's filter values selected, under the same visibility and pricing rules, with the version's
  heading, introduction above the listing and footer content below it.
- **FR-012**: The served page's head MUST carry the version's title and meta description, a
  self-referencing canonical (the first page's address for every sort, page-size, view or cursor
  state, *ruling OQ-3*; see FR-018), language alternates for every language in which the page is served, `x-default`
  when the channel's default language is one of them, social-preview title and description equal to
  the title and meta description, and the robots directive "index, follow" subject to the channel's
  default robots. *(Amended for page N ≥ 2 of a canonical state by
  `specs/221-numbered-pagination/` FR-026: `?page=N` is its own canonical, has no language alternates, and its title and
  description end in " – page N".)* A version without a meta description has none, on the sharing card
  either: the shop's general sentence MUST NOT stand in for it *(coordinator ruling of 2026-12-23,
  issue #2955; spec 221 FR-023)*.
- **FR-013**: Letter-case and trailing-slash variants of a landing address MUST answer one permanent
  redirect to the address; a slug of another language of the same page MUST answer one temporary
  redirect to the address in the requested language; a current but not effective category key MUST
  answer one permanent redirect to the landing address under the effective key — never two hops.
  *(Accepted exception, PR-4: an address typed by hand that has both a former key or slug **and** a
  filter in its query takes two — first to the page's address, then to the state the filter makes. No
  link the platform renders has that form.)*
- **FR-014**: A category request whose filter state equals an active landing page's filter set,
  in a language the page is served in, MUST answer one permanent redirect to the landing address,
  carrying every non-filter parameter over *(ruling OQ-5)*. The redirect MUST NOT be storable by any cache
  for longer than one hour.
- **FR-015**: Every link the listing renders to a filter state that equals a landing page's (active
  chips, clear links) MUST point at the landing address.
- **FR-016**: A category page MUST list, in a "popular selections" block, links to the active
  landing pages of that category served in the request's language, by heading, in the operator's
  order, **at most 24 links** (the first 24 in that order). A page the module's record says is empty
  (FR-023) MUST be left out and take no place of another; one the record does not know yet is linked.
  The block MUST NOT cost a product read per request, nor hold the page for a slow one: the record's
  refresh bound applies. *(Ruling 2026-12-24: an empty page is `noindex`, a visitor finds nothing on
  it, and it pushed pages with products out of the 24.)*
- **FR-017**: Filter, sort, page-size, view or cursor states of a category that no landing page
  matches MUST keep canonicalising to the category's address, except a state that carries the SEO
  module's filtered-listing `noindex` (FR-071), which carries no canonical.
- **FR-018**: A landing page's canonical MUST be its bare address — the language prefix, `/c/`, the
  category's effective key and the slug, with **no query parameter** — whatever parameters the request
  carries, including the sort, page-size, view, cursor and tracking parameters the FR-014 redirect
  carried over *(ruling OQ-5)*. *(Amended for page N ≥ 2 of a canonical state by
  `specs/221-numbered-pagination/` FR-026.)*
- **FR-019**: A landing page MUST be indexable ("index, follow", subject only to the channel's
  default robots) whatever the number of its filter values, except when its listing is empty
  (FR-023); the filtered-listing rule of FR-070 never applies to a landing address.

**Sitemap**

- **FR-020**: The module MUST contribute a landing-page content type to the channel sitemap through
  spec 217's declared source registry *(ruling OQ-7)*, listing, per active landing page, one entry per language in which it is served and whose
  category the categories file lists in that language, with the same alternates as the page head and
  the version's last content change as its last-modified time.
- **FR-021**: Addresses redirected by a URL redirect rule served to everyone MUST NOT be listed
  (applied centrally by spec 217).
- **FR-022**: A landing-page change, and a category change that moves or hides landing pages, MUST
  reach the sitemap within its freshness bound; the module reports these changes itself, through the
  source it contributes (spec 217's change relay), and nothing in the SEO module names them. A change
  to a category's activation or parent MUST be reported for the landing pages of that category **and
  of every descendant category**, since all of them may become reachable or unreachable.
- **FR-023**: A landing page version whose listing shows no product to an anonymous visitor on its
  channel in its language MUST still answer `200`, but MUST declare `noindex, follow` with no
  canonical and no language alternates, MUST NOT be listed in the sitemap, and MUST NOT be named as an
  alternate by its other versions. The page decides its own directive from the listing it renders; the
  sitemap, the other versions' alternates and "popular selections" (FR-016) use the module's record of
  which versions are empty,
  which may lag product changes by the module's refresh bound.

**Redirects (spec 213)**

- **FR-030**: The module MUST register its addresses with URL redirects as a tracked entity type, so
  that a slug change or a category address change leaves a permanent redirect from each former
  address to the landing page's current address, in one hop, while URL redirects is on — and so that
  a redirect rule may target a landing page *(ruling OQ-7)*. The registration MUST tell URL redirects
  which landing pages each of its change announcements names (spec 213's `changedIds`, T089a, which replaced the member proposed in
  the #2682 amendment), so a move is redirected within seconds; spec 213's periodic reconcile remains
  the bound when an announcement is lost.
- **FR-031**: Saving a version whose address is the source of a URL redirect rule MUST ask for
  confirmation in the editor and MUST produce a per-row warning in an import; with URL redirects off
  or absent, nothing is asked.
- **FR-032**: A landing address MUST be reported to URL redirects as live only while the version is
  servable (active, filters valid, category reachable, language offered, channel active) — the same
  condition under which it is reported as the landing page's current address — so that URL redirects
  never compiles away a redirect rule on account of an address that answers "not found".

**Admin, import/export, audit**

- **FR-040**: The module MUST register permissions `filter_landing_pages:read` and
  `filter_landing_pages:write`, command-palette actions for the list and for a new landing page, and
  ship every string in English and Polish.
- **FR-041**: The editor MUST show each version's resulting address, the number of products matching
  now on the channel in that language for an anonymous visitor (labelled approximate: it is counted
  with the catalogue's availability rules for the channel and language, not by rendering the
  storefront listing), the warnings of FR-031, and two warnings per language: no product matches
  (FR-023), and the count equals the bare category's, so the page would duplicate it.
- **FR-042**: Every create, update, activation change and delete MUST be one audited Command with
  before/after values; an import MUST be one audited Command per applied file recording the file name,
  the counts (created, updated, unchanged, refused, warnings) and the ids it touched — not each row's
  before/after values.
- **FR-043**: "Filter landing pages" MUST be an entity of the import/export centre with export (all
  or filtered) and import (create and update by channel and code) of a CSV file of at most 50 000 rows,
  with a dry run reporting per row *(ruling OQ-8)*.
- **FR-044**: *(Retired by ruling OQ-2, condition b: the setting "Do not index filtered listings" is
  the SEO module's — FR-073.)*

**Off-state and scoping**

- **FR-050**: With the module off, landing addresses MUST answer "not found", query states MUST NOT
  redirect, no landing link or "popular selections" block MUST be rendered, the sitemap MUST name no
  landing-page file, the admin MUST show no surface, the API MUST answer "module disabled", and
  nothing MUST be deleted *(ruling OQ-9)*. The listing robots rules (FR-070 – FR-075) are
  unaffected.
- **FR-051**: Landing pages MUST be platform configuration bound to sales channels; the storefront
  MUST receive only the landing pages of its resolved channel, and an unresolved channel MUST receive
  none.
- **FR-052**: The module's description on the platform modules screen (the activation control), in
  English and Polish, MUST warn that switching it off makes every landing page address answer "not
  found", and say that landing pages are retired by importing redirect rules into URL redirects first
  *(ruling OQ-9)*.
- **FR-053**: The module MUST be on by default for new and upgraded instances *(ruling OQ-10)*. Being
  on MUST change no storefront answer until a landing page is defined.

**Documentation**

- **FR-060**: The module MUST ship a documentation page in English and Polish (what a landing page
  is, the address rules, indexing and canonical rules, the pagination choice, the sitemap, redirects,
  the file format, the off-state and retiring landing pages through URL redirects), and the release's
  upgrade note MUST say what a custom storefront adds to serve landing pages. The SEO module's page
  MUST describe the filter-threshold rule, and the upgrade note MUST name as **breaking** (rulings
  OQ-2, A, B, C): for every instance with the SEO module on, filtered category and catalogue listings at
  two or more filters become `noindex` without canonical or alternates (kept as today with the setting
  at "Never"); for every instance, catalogue pages with a search query (`/catalog?q=…`) become
  `noindex` without canonical or alternates, with no setting. It MUST cite spec 217's upgrade note for
  the search page (`/search`) leaving the index rather than announce it again, and say what a custom
  storefront adds to apply both rules.

**Listing robots policy (filter threshold owned by the SEO module, rulings OQ-2, A, B; catalogue search results route-declared, ruling C)**

- **FR-070**: With the SEO setting "Do not index filtered listings" of the request's sales channel at
  "Two or more filters", a category listing state (`/c/<key>`) **or a catalogue listing state
  (`/catalog`)** with two or more active filter values — attribute values, plus one for any price
  bound; sort, page size, view and cursor never count — MUST carry the robots directive
  `noindex, follow`; at "Never" no directive is added for filters. The same rule MUST be applied to both
  surfaces by the same code *(ruling B)*. The stricter of this and the channel's default robots applies.
- **FR-071**: A listing state that carries a listing `noindex` (FR-070 or FR-075) MUST NOT carry a
  canonical link **or language alternates** *(ruling OQ-2, condition a; ruling A)*; a state that
  carries neither keeps its canonical and its alternates, as today.
- **FR-072**: The filter-threshold rule MUST be the SEO module's: it MUST apply whether the
  landing-pages module is on, off or not installed, and MUST be withdrawn only by switching the SEO
  module off, after which every category and catalogue state without a query behaves as before this
  feature *(ruling OQ-2, condition b)*.
- **FR-073**: The setting "Do not index filtered listings" (default "Two or more filters") MUST take an
  all-channels value and per-channel values in the Settings module's SEO group, with label,
  description and choices in English and Polish; the SEO module's description on the platform modules
  screen MUST say that switching it off also withdraws this rule. There MUST be no setting for search
  results *(ruling C)*.
- **FR-074**: A storefront that does not apply the threshold rule, and a backend that does not offer
  it, MUST leave filtered states as they are today; neither side fails because the other is older.
- **FR-075**: A catalogue request (`/catalog`) carrying a non-blank `q` MUST carry `noindex, follow`
  with no canonical and no language alternates, whatever its filters, other parameters or the SEO
  setting, and whether the SEO module is on or off — declared by the catalogue route itself, exactly as
  the search route declares it for every search state *(ruling C; spec 217 ruling OQ-13)*.

### Key Entities

- **Filter landing page** — a sales channel, a category, a code, a set of filter values (attribute
  and values), an active flag, an operator order within its category.
- **Landing page version** — one language of a landing page: slug, title, meta description,
  heading, introduction and footer content, last content change.
- **Landing page address** — the storefront address of a version on its channel, derived from the
  category's effective key in that language and the slug; never stored as the source of truth.
- **Listing robots policy** — one SEO setting per sales channel (with an all-channels value): "Do not
  index filtered listings" ("Never" / "Two or more filters"). Not a landing-page attribute (rulings
  OQ-2, B). Search results have no setting (ruling C).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100 % of active, valid landing pages answer `200` at their address in every language
  they have; every non-empty version carries a self canonical and alternates equal to its sitemap
  entry's, and every empty version (FR-023) carries `noindex, follow`, no canonical, no alternates and
  no sitemap entry (fixture of 50 pages over 2 channels × 2 languages, 5 of them empty in one
  language).
- **SC-002**: 100 % of query states equal to a landing page's reach it in exactly one hop, and 0 % of
  states that differ by one value are redirected (fixture of 200 states).
- **SC-003**: A category or landing page render with landing pages defined adds no more than 20 ms
  at p95 to the same render without the module (cached lookups), measured on a category with 500
  landing pages.
- **SC-004**: With the module off, the storefront's answers to a fixed list of 100 addresses
  (landing addresses, matching query states, plain category states) are identical in status,
  `Location`, robots directive and canonical to an instance where the module was never installed with
  the same SEO settings; with the module on and no landing page defined, they are identical too,
  whatever the SEO setting is (ruling OQ-10).
- **SC-005**: After a slug or category key change with URL redirects on, 100 % of former addresses
  answer one permanent redirect to the current address within spec 213's bound.
- **SC-006**: A dry run of a 10 000-row file completes in under 60 seconds and reports every planted
  defect (zero misses on the fixture); export → import of an unchanged file changes nothing.
- **SC-007**: An operator creates a landing page with one language in under 3 minutes.
- **SC-008**: Over a fixture of category and `/catalog` states with 0 – 3 filter values, with and
  without a price bound, a cursor and a `q`, under both setting values, with the SEO module on and off
  and the landing-pages module on and off, 100 % of responses carry **either** a canonical with its
  alternates **or** the listing `noindex` with neither, never both, and each carries the one
  FR-070 – FR-075 prescribe.

## Assumptions

- The reference storefront (`storefront/`) serves landing pages; a custom storefront serves them by
  calling the same published endpoints (upgrade note).
- Filters on the storefront keep their current parameter grammar (`filter[attr.<key>]=<value>`,
  `minPrice`, `maxPrice`); this feature reads it, it does not change it.
- Pagination stays cursor-based; numbered pages are out of scope (ruling OQ-3; follow-up #2698).
- The filter-threshold rule is the SEO module's and ships with this feature's integration series
  because the owner ruled it here; it has no dependency on landing pages. The `/catalog?q=…` rule ships
  in the same pull request but is the catalogue route's own declaration (ruling C).
- The search page's robots and its absence from the sitemap are spec 217's (ruling OQ-13, tasks T050a
  and T051; `specs/217-sitemap-index/`).
- Landing pages carry no audience of their own: the page is public, and its listing shows each
  visitor what the category listing would show them.
- Category addresses follow spec 214. Until 214 lands, a category's key is its slug in every
  language, which is the same contract with only global keys.
- The sitemap is spec 217's. Until 217 lands, landing pages are not in a sitemap; the sitemap
  phase of this feature is delivered after 217's registry exists.
- Automatic redirects are spec 213's. Without 213, a slug change leaves no redirect; since landing
  pages are new, no address existing before this feature can break.

## Out of scope

- Price-range landing pages *(ruling OQ-4)*; numeric-range attribute filters.
- Numbered pagination and self-canonical paginated pages *(ruling OQ-3)* — issue #2698.
- The search page (`/search`): its robots, canonical and alternates in every state, and its absence
  from the sitemap and `llms.txt`, are spec 217's (ruling OQ-13, T050a); this feature does not edit
  217's files or that page.
- Landing pages on `/catalog` or the search page (no category).
- Per-page robots overrides on landing pages (#2689).
- Automatically generated landing pages (from search demand or analytics).
- A record tab on the category screen listing its landing pages (follow-up).
- SEO metadata overrides of landing pages through the `seo` module *(ruling OQ-6)*.
- Undoing an import as a whole (each row is audited; follow-up if asked).

## Follow-ups

- **#2698** — stable numbered pagination (`?page=N`) with self-canonical pages, the alternative to
  ruling OQ-3 that needs a listing change of its own.
- An admin action converting landing pages into URL redirect rules before switching the module off
  (ruling OQ-9, alternative b).
- A "Landing pages" record tab on the category screen; an admin global-search provider.
- Per-page robots (#2689) for landing pages.

## Owner rulings

Recorded 2026-12-17, made on the owner's behalf; the owner asked for breaking changes to be made now.
Each ruling keeps the alternatives that were considered. Tasks that implement a ruling keep their
`[OQ-n]` tag in `tasks.md` for traceability; none is blocked.

- **OQ-1 — Address shape.** **Ruling: nested under the category** (as recommended),
  `/c/<category key>/<slug>`, slug unique per category, channel and language. It keeps the category
  in the address (relevance, breadcrumbs), uses the `/c/<key>/…` space spec 214 left free on purpose,
  collides with nothing (CMS pages, products and blog all live elsewhere), and a category move moves
  its landing pages, which spec 213 redirects. *Alternatives considered*: (a) an **operator slug at
  the root** (`/wiertarki-bosch`) — collides with the CMS catch-all route and the reserved storefront
  segments, needs a cross-module uniqueness check against CMS pages, and loses the category context;
  (b) **both**, per page — two resolution paths, two uniqueness rules and a choice operators have to
  understand, for a marginal gain.
- **OQ-2 — `noindex, follow` on filtered listings.** **Ruling: yes, at two or more active filter
  values, behind a per-channel setting ("Never" / "Two or more filters") defaulting to "Two or more
  filters".** It is **breaking** (filtered listings of every upgraded instance change robots) and
  ships through this feature's integration branch with an upgrade note (FR-060). Those states already
  canonicalise to the category, so this turns a hint into a directive and stops crawl budget leaking
  into the facet space, while `follow` keeps link equity flowing to products. Two binding conditions:
  - **(a) No mixed signals.** A listing state that carries `noindex, follow` carries **no** canonical
    to the category — the canonical is omitted there. Below the threshold, today's canonical to the
    category stays (FR-071). Ruling A extends this to the language alternates.
  - **(b) The rule is a listing SEO policy owned by the SEO module**, not by the landing-pages module,
    because it must apply whether or not landing pages are on (FR-072). The setting, its admin
    surface (the Settings module's SEO group), its tests and its off-state (SEO off ⇒ withdrawn, every
    state as before this feature) are the SEO module's; it ships as its own pull request in that
    module (`plan.md` PR-9). Research R-5 records why `seo` and not `catalog`'s listing route.

  *Alternatives considered*: default "Never" (opt-in, byte-identical upgrade); a threshold of one
  filter (de-indexes states some shops rank for today); no setting at all; the setting in the
  landing-pages module (the first draft — switching landing pages off would have withdrawn a policy
  that has nothing to do with them); `noindex` beside the canonical (contradictory signals: the
  canonical says "index the category instead", the directive says "do not index this").
- **A — Language alternates on `noindex` listings.** **Ruling (2026-12-17): accepted** — a listing
  state that carries the listing `noindex` carries **no hreflang alternates** as well as no canonical
  (FR-071). The alternates name the bare listing in other languages — the canonical's signal by another
  name — and search engines disregard hreflang on a `noindex` page anyway. *Alternative considered*:
  keep the alternates (the first reading of OQ-2 (a), which named only the canonical).
- **B — Scope widened to the catalogue listing and to search results.** **Ruling (2026-12-17):
  widened** — its search part **superseded by ruling C** the same day. The premise that search results
  were already kept out of the index is false today: `storefront/app/(catalog)/search/page.tsx`
  declares itself indexable, lists hreflang alternates and canonicalises every `/search?q=…` to
  `/search`, and `/search` is in the storefront's sitemap route table (`storefront/app/sitemap.ts`
  `SITEMAP_STATIC_ROUTES`); `/catalog` takes the same filter, price and `q` parameters as a category and
  canonicalises them to `/catalog`. What stands: the threshold rule covers `/c/<key>` and `/catalog`
  through the same code (FR-070). What ruling C replaced: B made search results a per-channel switch,
  "Do not index search results" (`seo.noindex_search_results`), chosen over a third value of the filter
  setting. *Alternatives considered*: leave search to its canonical (a canonical is a hint, and every
  result page stays crawlable as an indexable page); a third value of the filter setting.
- **C — Search `noindex` is structural, not a setting.** **Ruling (2026-12-17).** Spec 217's ruling
  OQ-13 (accepted) makes the search page `noindex, follow` in **every** state — bare and with a query —
  with no canonical and no alternates, declared by the route itself (217 PR-4, task T050a), held by
  `check:storefront-indexability`, with `llms.txt` no longer naming search
  (`specs/217-sitemap-index/`). A switch could only be turned off by failing that check, so this
  feature adds **no** `seo.noindex_search_results`, no header and no policy member for it, and does not
  touch the search page; "bare `/search` keeps its head" is withdrawn — the search page's robots are
  217's. `seo.noindex_filtered_listings` covers only the `/c/<key>` and `/catalog` filter threshold.
  **`/catalog?q=…`, verified against the code, renders the same results as `/search?q=…`**: the search
  page's body is `CatalogPage(props)` with the same `searchParams` between two hooks, and its only extra
  is a fire-and-forget phrase record (`search/page.tsx` doc block: "functionally identical to
  `/catalog?q=…`"). So `/catalog?q=…` follows the search route's rule the same way — declared by the
  catalogue route, `noindex, follow` with no canonical and no alternates whenever `q` is non-blank,
  whatever the filter setting and whether `seo` is on or off (FR-075). This is a change this feature
  makes, so its upgrade note announces it; the search page leaving the index is announced by 217 and
  cited (FR-060). *Alternatives considered*: keep the switch (it could only be turned off by failing
  217's check); make `/catalog?q=…` settings-driven (the same results would be indexable at one address
  and not the other); redirect `/catalog?q=…` to `/search?q=…` (changes navigation, out of this
  ruling's scope).
- **OQ-3 — Pagination canonical.** *(Amended for page N ≥ 2 of a canonical state by
  `specs/221-numbered-pagination/` FR-026.)* **Ruling: keep today's rule** (as recommended) — page 2+ of a
  category or landing page canonicalises to the first page, indexable and followed (unless the state
  carries the filtered-listing `noindex`, then without a canonical, per OQ-2 (a)). The storefront
  paginates by an opaque cursor that changes when the catalogue changes, so "page 2" has no stable
  address a self-canonical could name; the products themselves are in the sitemap. Follow-up: issue
  **#2698** (stable numbered pagination with self-canonical pages). *Alternatives considered*: (a)
  self-canonical per page, Google's current guidance — only meaningful with numbered, stable page
  addresses (`?page=N`), a listing change that is its own feature (#2698); (b) `noindex, follow` on
  page 2+ — long-standing `noindex` pages are eventually treated as `nofollow`, which cuts product
  discovery.
- **OQ-4 — Brand and price range.** **Ruling: attribute values only, no price range** (as
  recommended). The platform has no brand entity: brand is an attribute, so "brand" landing pages are
  attribute landing pages. A listing narrowed by price depends on the visitor's price book, currency
  and whether price ordering is offered at all (feature 086 FR-023), so an "under 500 zł" page shows
  different products to different visitors — not a stable indexable page. *Alternatives considered*:
  a stored price range evaluated for the anonymous audience in the channel's default currency; a
  brand concept.
- **OQ-5 — The query-parameter form of a landing state.** **Ruling: a permanent redirect (308) to the
  clean address** (as recommended), carrying sort, page size, view, cursor and tracking parameters
  (FR-014). **The clean address's canonical stays its bare address, without those parameters**
  (FR-018). The filter panel is a plain GET form (it works without JavaScript), so a submit can only
  reach the clean address through a redirect; a redirect consolidates links, and the cache bound (one
  hour) limits the effect of a later deactivation. *Alternatives considered*: (a) a canonical to the
  clean address only — the same content at two addresses, and every submit leaves the visitor on the
  query form; (b) a temporary redirect — weaker consolidation signal, no browser-cache risk.
- **OQ-6 — Content model.** **Ruling: as recommended** — **the landing page's own fields** for title,
  meta description and heading, and **Page Builder documents** for the introduction and the footer,
  the model category content already uses (`CategoryContent`, the `category.content.editor` zone filled
  by `cms`). Title and description are the page's defining content rather than overrides of a derived
  value, so they are not `seo` override rows (the `seo` entity type list stays closed). *Alternatives
  considered*: (a) rich text (a second content model the storefront does not use for listings); (b)
  title and description as `seo` overrides with a new `landing_page` entity type — makes `seo` resolve
  this module's pages and makes the page's head depend on `seo` being on.
- **OQ-7 — Which module owns it.** **Ruling: a new module, `filter_landing_pages`** (as recommended),
  depending on `catalog` (non-deactivatable). It owns its records, the storefront contract, its sitemap
  source — registered with spec 217's declared source registry — and its address source — registered
  with spec 213's address-source registry; it is switchable on its own. It does **not** own the
  filtered-listing robots rule (OQ-2 (b)). *Alternatives considered*: (a) **inside `seo`** — `seo`
  describes pages; this one owns pages with content and addresses, and switching off robots and
  sitemaps would withdraw shop pages with them; (b) **inside `catalog`** — `catalog` is
  non-deactivatable, so landing pages could never be switched off (Principle XVII), and `catalog`
  would own marketing content and an import entity it has no use for.
- **OQ-8 — File format.** **Ruling: one row per landing page and language** (as recommended) —
  columns `channel`, `code`, `language`, `category`, `filters`, `active`, `position`, `slug`, `title`,
  `metaDescription`, `heading` — with `filters` as `key=value|value;key2=value` (attribute keys and
  option values, the storefront's own spellings), the page's shared columns repeated on each of its
  rows and required to agree, and the Page Builder documents left out of the file. It is the shape a
  Magento store-view export produces (one row per store view) and keeps long text one cell per row.
  *Alternatives considered*: (a) one row per landing page with `slug@<language>` columns (the grammar
  of specs 214 and 216) — wide files with many long text columns; (b) a JSON `filters` column —
  unfriendly in a spreadsheet; (c) carry the Page Builder documents as JSON cells — large, fragile in
  spreadsheets.
- **OQ-9 — Where landing addresses go while the module is off.** **Ruling: "not found"** (as
  recommended), as if never installed (Principle XVII), documented: to retire landing pages for good,
  export them and import redirect rules into URL redirects first (the documentation gives the column
  mapping). **The module's description on the activation control (`module.description`, English and
  Polish) warns that switching off makes every landing address answer "not found"** (FR-052).
  *Alternatives considered*: (a) the storefront redirects landing addresses to their category while
  the module is off — an off module would still shape responses, which XVII forbids; (b) an admin
  action that converts landing pages into URL redirect rules before switching off — useful, deferred
  as a follow-up.
- **OQ-10 — Activation default.** **Ruling: on** for new and upgraded instances. Because the
  filtered-listing robots rule lives in the SEO module (OQ-2 (b)), being on changes **nothing** for a
  shop until it defines a landing page (FR-053, SC-004); the robots change an upgraded shop sees is the
  SEO module's, and the setting there turns it off. *Alternative considered*: off by default
  (operators opt in) — it would buy no upgrade safety now that the module has no effect without a
  landing page, and would hide the feature.
