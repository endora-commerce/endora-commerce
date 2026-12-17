# Feature Specification: Filter landing pages — indexable filter combinations per sales channel and language

**Feature Branch**: `feat/218-filter-landing-pages`
**Created**: 2026-12-17
**Status**: Draft — owner questions recorded below (§ *Questions for the owner*) with
recommendations; the design proceeds on the recommendations, and every dependent task is tagged
`[OQ-n]`.
**Input**: GitHub issue #2668 ("Indexable filter-combination landing pages"). Related:
#2666 → `specs/213-url-redirects/` (automatic redirects when an address changes; the redirect-rule
read port, amended by issue #2682 with `rulesAtSources`), #2670 → `specs/214-category-url-keys/`
(category addresses per sales channel × language; PR #2679), #2667 → `specs/217-sitemap-index/`
(the sitemap source registry; PR #2696), #2673 → `specs/216-seo-metadata-import-export/`, #2689
(per-page robots `noindex`, future).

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
   on the landing page's address with the canonical still the landing page's address.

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
   `/c/wiertarki/bosch` *(OQ-5)*.
2. **Given** the same, **When** the request also carries `sort`, `limit`, `view`, `cursor` or
   tracking parameters (`utm_*`, `gclid`, …), **Then** the redirect carries them over unchanged.
3. **Given** a state that differs in any filter — an extra value, another attribute, a price bound —
   **When** it is requested, **Then** it is served as today (no redirect).
4. **Given** the filter values arrive in another order or repeated
   (`?filter[attr.brand]=bosch&filter[attr.brand]=bosch`), **Then** the state is compared as a set
   and still redirects.
5. **Given** a visitor on `/c/wiertarki?filter[attr.brand]=bosch&filter[attr.voltage]=18v`, **When**
   the "remove 18 V" chip is rendered, **Then** its link is `/c/wiertarki/bosch`.
6. **Given** a category with landing pages, **When** its page is rendered in a language, **Then** a
   "popular selections" list links every active landing page of that category that has a version in
   that language, by its heading; a category without any renders no list.
7. **Given** a landing page that has no version in the visitor's language, **When** the matching
   query state is requested in that language, **Then** it is served as today (no redirect).
8. **Given** the landing page is inactive, **Then** nothing redirects or links to it.

---

### User Story 3 — Every other combination stays out of the index (Priority: P1)

A shop with 40 filterable attributes produces millions of filter states. Only the operator's landing
pages are meant to be indexed; every other state keeps pointing at its category, and states with two
or more active filters tell search engines not to index them while still following their links.

**Why this priority**: the issue's second point; defining a few landing pages must not invite
crawlers into the rest of the facet space.

**Independent Test**: read the head of a category page with zero, one, two and three active filters,
with and without a landing page for one of the states, under each setting value.

**Acceptance Scenarios**:

1. **Given** no landing page matches, **When** a category page with any filter, sort or cursor is
   rendered, **Then** its canonical is the category's own address (as today).
2. **Given** the setting "Do not index filtered listings" is "Two or more filters" (the
   recommended default, *OQ-2*), **When** a category page with two or more active filter values (a
   price bound counts as one) is rendered, **Then** its robots directive is `noindex, follow`; with
   one active filter value it is unchanged.
3. **Given** the setting is "Never", **Then** no category page's robots directive changes.
4. **Given** the channel's default robots already forbids indexing, **Then** the stricter directive
   wins on every page (the `seo` rule "it only adds restrictions").
5. **Given** sort, page size, view and the cursor, **Then** they never count as filters.
6. **Given** page 2 or later of a category or landing page (a request carrying a cursor), **When**
   its head is read, **Then** the canonical is the first page's address — the category's or the
   landing page's *(OQ-3)* — and the robots directive is what that page's filter state gives.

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
   (unreachable, or not a member of the channel), one without a version in a language, or one whose
   address a URL redirect rule served to everyone redirects, **Then** that address is not listed.
3. **Given** a landing page is created, edited, deactivated or deleted, or its category's address
   changes, **Then** the sitemap reflects it within the sitemap's freshness bound (spec 217).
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

---

### User Story 7 — Import and export landing pages (Priority: P2)

An integrator migrating from Magento exports the old shop's layered-navigation landing pages,
converts them to the platform's file, and imports them through the import/export centre. A dry run
first reports, row by row, what would be created or updated and what is refused.

**Why this priority**: the issue's migration case; hundreds of pages cannot be typed in.

**Independent Test**: export, edit, dry-run, apply, export again and compare.

**Acceptance Scenarios**:

1. **Given** landing pages exist, **When** they are exported, **Then** the file holds one row per
   landing page and language *(OQ-8)*, carrying channel, page code, category, filters, active flag,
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
   the answer is "not found" — exactly as if the module had never been installed *(OQ-9)*.
2. **Given** it is off, **When** a query state that matched a landing page is requested, **Then** it
   is served as today, with no redirect, no landing links and no "popular selections" list; and no
   `noindex` is added for filter count.
3. **Given** it is off, **Then** the admin shows no sidebar entry, ⌘K action, settings group or
   import/export entity, its API answers "module disabled", and the sitemap names no landing-page
   file.
4. **Given** it is switched back on, **Then** every landing page, version and setting is as it was,
   and the storefront serves them again within the cache bound.
5. **Given** a slug changed while URL redirects was on and this module is then switched off, **Then**
   the URL redirects rule targeting the landing page resolves to nothing and does not redirect (the
   target is unknown, not deleted), and is not removed.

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
- **No product matches**: the page still answers `200` with its content and an empty listing; the
  editor and list show "no products match now" so the operator can decide.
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
- **A cached redirect from the query form after the landing page is deactivated**: the permanent
  redirect is never storable for longer than one hour, so for at most that long a browser may still go
  to the clean address and receive "not found"; documented.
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
  *(OQ-4)*.
- **FR-003**: Two landing pages of one channel MUST NOT have the same category and filter set.
- **FR-004**: A version MUST have a slug, a title, a heading, and MAY have a meta description, an
  introduction and a footer content *(OQ-6)*. The slug MUST be lower-case words joined by hyphens,
  at most 160 characters, compared after normalisation (lower case, NFC), and unique among the
  versions of one category, channel and language *(OQ-1)*.
- **FR-005**: A channel MUST hold at most 20 000 landing pages.

**Storefront**

- **FR-010**: A version MUST be served at the category's effective address in that language followed
  by its slug — `/<language prefix>/c/<category key>/<slug>` *(OQ-1)* — while the page is active,
  its filters valid, its category reachable on the channel, and the language offered by the channel;
  otherwise the address MUST answer "not found".
- **FR-011**: The served page MUST list exactly the products the category listing shows with the
  page's filter values selected, under the same visibility and pricing rules, with the version's
  heading, introduction above the listing and footer content below it.
- **FR-012**: The served page's head MUST carry the version's title and meta description, a
  self-referencing canonical (the first page's address for every sort, page-size, view or cursor
  state, *OQ-3*), language alternates for every language in which the page is served, `x-default`
  when the channel's default language is one of them, social-preview title and description equal to
  the title and meta description, and the robots directive "index, follow" subject to the channel's
  default robots.
- **FR-013**: Letter-case and trailing-slash variants of a landing address MUST answer one permanent
  redirect to the address; a slug of another language of the same page MUST answer one temporary
  redirect to the address in the requested language; a current but not effective category key MUST
  answer one permanent redirect to the landing address under the effective key — never two hops.
- **FR-014**: A category request whose filter state equals an active landing page's filter set,
  in a language the page is served in, MUST answer one permanent redirect to the landing address,
  carrying every non-filter parameter over *(OQ-5)*. The redirect MUST NOT be storable by any cache
  for longer than one hour.
- **FR-015**: Every link the listing renders to a filter state that equals a landing page's (active
  chips, clear links) MUST point at the landing address.
- **FR-016**: A category page MUST list, in a "popular selections" block, links to the active
  landing pages of that category served in the request's language, by heading, in the operator's
  order.
- **FR-017**: Filter, sort, page-size, view or cursor states of a category MUST keep canonicalising
  to the category's address; with the channel setting "Do not index filtered listings" at "Two or
  more filters", a category state with two or more active filter values (a price bound counting as
  one) MUST carry `noindex, follow` *(OQ-2)*. The stricter of this and the channel's default robots
  applies.

**Sitemap**

- **FR-020**: The module MUST contribute a landing-page content type to the channel sitemap
  (spec 217) listing, per active landing page, one entry per language in which it is served and whose
  category the categories file lists in that language, with the same alternates as the page head and
  the version's last content change as its last-modified time.
- **FR-021**: Addresses redirected by a URL redirect rule served to everyone MUST NOT be listed
  (applied centrally by spec 217).
- **FR-022**: A landing-page change, and a category change that moves or hides landing pages, MUST
  reach the sitemap within its freshness bound.

**Redirects (spec 213)**

- **FR-030**: The module MUST register its addresses with URL redirects as a tracked entity type, so
  that a slug change or a category address change leaves a permanent redirect from each former
  address to the landing page's current address, in one hop, while URL redirects is on — and so that
  a redirect rule may target a landing page.
- **FR-031**: Saving a version whose address is the source of a URL redirect rule MUST ask for
  confirmation in the editor and MUST produce a per-row warning in an import; with URL redirects off
  or absent, nothing is asked.

**Admin, import/export, audit**

- **FR-040**: The module MUST register permissions `filter_landing_pages:read` and
  `filter_landing_pages:write`, command-palette actions for the list and for a new landing page, and
  ship every string in English and Polish.
- **FR-041**: The editor MUST show each version's resulting address, the number of products matching
  now on the channel for an anonymous visitor, and the warnings of FR-031, before saving.
- **FR-042**: Every create, update, activation change, delete and import MUST be one audited
  Command with before/after values.
- **FR-043**: "Filter landing pages" MUST be an entity of the import/export centre with export (all
  or filtered) and import (create and update by channel and code) of a CSV file of at most 50 000 rows,
  with a dry run reporting per row *(OQ-8)*.
- **FR-044**: The channel setting "Do not index filtered listings" MUST be editable per channel and
  for all channels in the Settings module.

**Off-state and scoping**

- **FR-050**: With the module off, landing addresses MUST answer "not found", query states MUST NOT
  redirect, no landing link, "popular selections" block or filter-count `noindex` MUST be rendered,
  the sitemap MUST name no landing-page file, the admin MUST show no surface, the API MUST answer
  "module disabled", and nothing MUST be deleted *(OQ-9)*.
- **FR-051**: Landing pages MUST be platform configuration bound to sales channels; the storefront
  MUST receive only the landing pages of its resolved channel, and an unresolved channel MUST receive
  none.

**Documentation**

- **FR-060**: The module MUST ship a documentation page in English and Polish (what a landing page
  is, the address rules, indexing and canonical rules, the pagination choice, the sitemap, redirects,
  the file format, the off-state), and the release's upgrade note MUST say what a custom storefront
  adds to serve landing pages and what changes for existing filtered listings.

### Key Entities

- **Filter landing page** — a sales channel, a category, a code, a set of filter values (attribute
  and values), an active flag, an operator order within its category.
- **Landing page version** — one language of a landing page: slug, title, meta description,
  heading, introduction and footer content, last content change.
- **Landing page address** — the storefront address of a version on its channel, derived from the
  category's effective key in that language and the slug; never stored as the source of truth.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100 % of active, valid landing pages answer `200` at their address in every language
  they have, with a self canonical and alternates equal to their sitemap entry's (fixture of 50 pages
  over 2 channels × 2 languages).
- **SC-002**: 100 % of query states equal to a landing page's reach it in exactly one hop, and 0 % of
  states that differ by one value are redirected (fixture of 200 states).
- **SC-003**: A category or landing page render with landing pages defined adds no more than 20 ms
  at p95 to the same render without the module (cached lookups), measured on a category with 500
  landing pages.
- **SC-004**: With the module off, the storefront's answers to a fixed list of 100 addresses
  (landing addresses, matching query states, plain category states) are identical in status,
  `Location` and robots directive to an instance where the module was never installed; with the
  module on, no landing page defined and the setting at "Never", they are identical too.
- **SC-005**: After a slug or category key change with URL redirects on, 100 % of former addresses
  answer one permanent redirect to the current address within spec 213's bound.
- **SC-006**: A dry run of a 10 000-row file completes in under 60 seconds and reports every planted
  defect (zero misses on the fixture); export → import of an unchanged file changes nothing.
- **SC-007**: An operator creates a landing page with one language in under 3 minutes.

## Assumptions

- The reference storefront (`storefront/`) serves landing pages; a custom storefront serves them by
  calling the same published endpoints (upgrade note).
- Filters on the storefront keep their current parameter grammar (`filter[attr.<key>]=<value>`,
  `minPrice`, `maxPrice`); this feature reads it, it does not change it.
- Pagination stays cursor-based; numbered pages are out of scope.
- Landing pages carry no audience of their own: the page is public, and its listing shows each
  visitor what the category listing would show them.
- Category addresses follow spec 214. Until 214 lands, a category's key is its slug in every
  language, which is the same contract with only global keys.
- The sitemap is spec 217's. Until 217 lands, landing pages are not in a sitemap; the sitemap
  phase of this feature is delivered after 217's registry exists.
- Automatic redirects are spec 213's. Without 213, a slug change leaves no redirect; since landing
  pages are new, no address existing before this feature can break.

## Out of scope

- Price-range landing pages *(OQ-4)*; numeric-range attribute filters.
- Numbered pagination and self-canonical paginated pages *(OQ-3)*.
- Landing pages on `/catalog` or the search page (no category).
- Per-page robots overrides on landing pages (#2689).
- Automatically generated landing pages (from search demand or analytics).
- A record tab on the category screen listing its landing pages (follow-up).
- SEO metadata overrides of landing pages through the `seo` module *(OQ-6)*.
- Undoing an import as a whole (each row is audited; follow-up if asked).

## Questions for the owner

Each is decided on its recommendation; dependent tasks are tagged `[OQ-n]`, so an override changes
only those tasks.

- **OQ-1 — Address shape.** *Recommendation*: **nested under the category**,
  `/c/<category key>/<slug>`, slug unique per category, channel and language. It keeps the category
  in the address (relevance, breadcrumbs), uses the `/c/<key>/…` space spec 214 left free on purpose,
  collides with nothing (CMS pages, products and blog all live elsewhere), and a category move moves
  its landing pages, which spec 213 redirects. *Alternatives*: (a) an **operator slug at the root**
  (`/wiertarki-bosch`) — collides with the CMS catch-all route and the reserved storefront segments,
  needs a cross-module uniqueness check against CMS pages, and loses the category context; (b)
  **both**, per page — two resolution paths, two uniqueness rules and a choice operators have to
  understand, for a marginal gain.
- **OQ-2 — `noindex, follow` on filtered listings.** *Recommendation*: **yes, at two or more active
  filter values**, behind a per-channel setting of this module ("Never" / "Two or more filters"),
  **default "Two or more filters"**. Those states already canonicalise to the category, so this turns
  a hint into a directive and stops crawl budget leaking into the facet space, while `follow` keeps
  link equity flowing to products. It is the one behaviour an upgraded instance sees without defining
  a landing page; the upgrade note says so. *Alternatives*: default "Never" (opt-in, byte-identical
  upgrade); a threshold of one filter (de-indexes states some shops rank for today); no setting at
  all.
- **OQ-3 — Pagination canonical.** *Recommendation*: **keep today's rule** — page 2+ of a category
  or landing page canonicalises to the first page, indexable and followed. The storefront paginates by
  an opaque cursor that changes when the catalogue changes, so "page 2" has no stable address a
  self-canonical could name; the products themselves are in the sitemap. *Alternatives*: (a)
  self-canonical per page, Google's current guidance — only meaningful with numbered, stable page
  addresses (`?page=N`), a listing change that is its own feature; (b) `noindex, follow` on page 2+ —
  long-standing `noindex` pages are eventually treated as `nofollow`, which cuts product discovery.
- **OQ-4 — Brand and price range.** *Recommendation*: **attribute values only**. The platform has no
  brand entity: brand is an attribute, so "brand" landing pages are attribute landing pages. **No
  price range**: a listing narrowed by price depends on the visitor's price book, currency and whether
  price ordering is offered at all (feature 086 FR-023), so a "under 500 zł" page shows different
  products to different visitors — not a stable indexable page. *Alternatives*: allow a stored price
  range evaluated for the anonymous audience in the channel's default currency; add a brand concept.
- **OQ-5 — The query-parameter form of a landing state.** *Recommendation*: **a permanent redirect
  to the clean address**, carrying sort, page size, view, cursor and tracking parameters. The filter
  panel is a plain GET form (it works without JavaScript), so a submit can only reach the clean
  address through a redirect; a redirect consolidates links, and the cache bound (one hour) limits the
  effect of a later deactivation. *Alternatives*: (a) a canonical to the clean address only — the
  same content at two addresses, and every submit leaves the visitor on the query form; (b) a
  temporary redirect — weaker consolidation signal, no browser-cache risk.
- **OQ-6 — Content model.** *Recommendation*: **the landing page's own fields** for title, meta
  description and heading, and **Page Builder documents** for the introduction and the footer — the
  model category content already uses (`CategoryContent`, the `category.content.editor` zone filled
  by `cms`), so blocks, sanitisation and the editor are the existing ones. Title and description are
  the page's defining content rather than overrides of a derived value, so they are not `seo`
  override rows (the `seo` entity type list stays closed). *Alternatives*: (a) rich text (a second
  content model the storefront does not use for listings); (b) title and description as `seo`
  overrides with a new `landing_page` entity type — makes `seo` resolve this module's pages and
  makes the page's head depend on `seo` being on.
- **OQ-7 — Which module owns it.** *Recommendation*: **a new module, `filter_landing_pages`**,
  depending on `catalog` (non-deactivatable). It owns its records, the storefront contract, the
  filtered-listing robots setting, its sitemap source and address source; it is switchable on its own.
  *Alternatives*: (a) **inside `seo`** — `seo` describes pages; this one owns pages with content and
  addresses, and switching off robots and sitemaps would withdraw shop pages with them; (b) **inside
  `catalog`** — `catalog` is non-deactivatable, so landing pages could never be switched off
  (Principle XVII), and `catalog` would own marketing content and an import entity it has no use for.
- **OQ-8 — File format.** *Recommendation*: **one row per landing page and language** — columns
  `channel`, `code`, `language`, `category`, `filters`, `active`, `position`, `slug`, `title`,
  `metaDescription`, `heading` — with `filters` as `key=value|value;key2=value` (attribute keys and
  option values, the storefront's own spellings), the page's shared columns repeated on each of its
  rows and required to agree, and the Page Builder documents left out of the file. It is the shape a
  Magento store-view export produces (one row per store view) and keeps long text one cell per row.
  *Alternatives*: (a) one row per landing page with `slug@<language>` columns (the grammar of specs
  214 and 216) — wide files with many long text columns; (b) a JSON `filters` column — unfriendly in
  a spreadsheet; (c) carry the Page Builder documents as JSON cells — large, fragile in spreadsheets.
- **OQ-9 — Where landing addresses go while the module is off.** *Recommendation*: **"not found"**,
  as if never installed (Principle XVII), and documented: to retire landing pages for good, export
  them and import redirect rules into URL redirects first (the documentation gives the column
  mapping). *Alternatives*: (a) the storefront redirects landing addresses to their category while
  the module is off — an off module would still shape responses, which XVII forbids; (b) an admin
  action that converts landing pages into URL redirect rules before switching off — useful, deferred
  as a follow-up.
- **OQ-10 — Activation default.** *Recommendation*: **on** for new and upgraded instances; with no
  landing page defined the only effect is OQ-2's directive, which the setting can turn off.
  *Alternative*: off by default (operators opt in; no upgrade effect at all).
