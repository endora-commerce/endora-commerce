# Feature Specification: Sitemap index per sales channel, split by type, without the 5 000-product cap

**Feature Branch**: `feat/217-sitemap-index`
**Created**: 2026-12-17
**Status**: Draft — approved for design by the owner on 2026-12-17; **owner rulings OQ-1 – OQ-8
recorded 2026-12-17** (§ *Owner rulings*), made on the owner's behalf: the owner asked for breaking
changes to be made now, while adoption is low. The same rulings added the declared-registry and
central-filter requirements (FR-028, FR-081, FR-082) and the off-state warnings (FR-073, FR-074).
**Revised 2026-12-17 after the architecture review of PR #2696** (B1, B2, S1 – S14, N1 – N14): no
ruling reopened; the changes are listed in § *Applied after the architecture review*. **Owner rulings
OQ-9 – OQ-12 and the restated OQ-7, 2026-12-17**, settle the review's consequences (§ *Owner rulings*)
and add admin visibility of an unadvertised or failing sitemap (FR-064 – FR-066).
**Input**: GitHub issue #2667 ("Sitemap index per channel, split by type, without the 5 000-product
cap"). Related: #2666 → `specs/213-url-redirects/` (redirect sources never in a sitemap),
`specs/214-category-url-keys/` (category addresses per channel × language), #2680 (category
visibility vs `sales_channel_categories`), #2689 (per-page robots `noindex`, future),
`specs/215-product-reviews/` (no separate review URLs), `specs/216-seo-metadata-import-export/`
(no sitemap effect), #2668 → spec 218 (filter-combination landing pages, future; contributes through
the declared source registry of FR-081 without a change here).

## Context

A shop with tens of thousands of products in several languages needs a sitemap that search
engines can read completely, that never exceeds the protocol's per-file limits (50 000 URLs and
50 MB uncompressed per file), and that Search Console can report on per section. Today there are
two sitemaps per sales channel, and they disagree:

- **The storefront's `/sitemap.xml`** — the one `robots.txt` and `llms.txt` name — is a single
  document walked live on every request. It **stops at 5 000 products**; every product past that
  is never advertised. It lists the storefront's own pages (home, catalogue, search, blog index,
  contact), products, every category on every channel (no membership filter), CMS pages, and only
  the blog's top-level categories and *latest* posts. Every entry but CMS pages carries "now" as its
  last-modification time.
- **The backend's sitemap** (`seo` module, `GET /api/v1/catalog/sitemap.xml`) is cached per channel
  and marked stale when a product changes in a way that alters what it lists. It has no cap, but it
  is also a single document, it lists categories only when they are members of the channel, it lists
  CMS pages at their own slug rather than their full path, it lists no blog content and none of the
  storefront's own pages, and it regenerates inline on the request that finds it stale — which on a
  catalogue of hundreds of thousands of products is longer than a crawler waits.

So the sitemap crawlers are actually sent to is incomplete, and the complete one is not what they
are sent to. This feature makes **one** sitemap per sales channel: an index at the address crawlers
already know, pointing at files split by content type and chunked under the protocol limits, kept
fresh incrementally, listing every page an anonymous visitor can open and nothing else.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Search engines can discover every public product, whatever the catalogue size (Priority: P1)

A merchant with 120 000 products, sold in Polish and English on one sales channel, submits the
shop's sitemap to a search engine. The engine reads an index at the shop's usual sitemap address,
which names separate files for products, categories, content pages and blog content, and the product
files together list every product an anonymous visitor can open, in each language it is offered in.

**Why this priority**: it is the issue. Products past the 5 000th are invisible to crawlers today.

**Independent Test**: on a channel with more products than one file may hold, fetch the channel's
sitemap address, follow every file it names, and compare the set of product URLs with the set of
products an anonymous visitor can open on that channel.

**Acceptance Scenarios**:

1. **Given** a channel with 120 000 publicly visible products in two languages, **When** a crawler
   fetches the channel's sitemap address, **Then** it receives a sitemap index naming the product
   files, the category file(s), the content-page file(s), the blog file(s) and the storefront-pages
   file, and the product files together list 240 000 product URLs — none missing, none twice.
2. **Given** the same channel, **When** each named file is fetched, **Then** no file holds more than
   50 000 URLs or more than 50 MB, and each is a valid sitemap document.
3. **Given** two sales channels with different products, **When** each channel's sitemap is fetched
   at its own storefront address, **Then** each lists only its own channel's content, on its own
   address.
4. **Given** the backend's sitemap address and the storefront's sitemap address for the same
   channel, **When** both are fetched, **Then** the content files they lead to list exactly the same
   product, category, content-page and blog URLs (one source of truth).

---

### User Story 2 — Only pages a visitor can actually open are listed (Priority: P1)

A sitemap that lists a page that answers "not found", "sign in", or a redirect is a defect search
engines penalise. Every URL in every file is the canonical address of a page that answers an
anonymous visitor directly, right now.

**Why this priority**: a complete sitemap that also lists dead or hidden addresses is worse than an
incomplete one; restricted products must never leak.

**Independent Test**: a fixture with a product restricted to one organisation, a product outside
its publication window, an archived product, a product switched off in one language, an inactive
category, a category under an inactive parent, a non-member category, an unpublished CMS page, a
draft blog post, and a URL redirect rule over a live address — none appears; each appears again once
the reason is removed.

**Acceptance Scenarios**:

1. **Given** a product whose audience excludes anonymous visitors, **When** the sitemap is
   generated, **Then** none of its addresses appears in any file.
2. **Given** a product live in Polish and switched off in English on the channel, **When** the
   sitemap is generated, **Then** only its Polish address is listed.
3. **Given** a product whose publication window opens tomorrow, **When** the window opens, **Then**
   the product appears in the sitemap within 7 minutes — the catalogue's publication-window check runs
   every 5 minutes, plus the 2-minute bound of User Story 3 (FR-041).
4. **Given** a sales channel closed to anonymous visitors, **When** its sitemap address is fetched,
   **Then** it answers "not found": the channel advertises no sitemap.
5. **Given** a sales channel whose default robots directive forbids indexing — or whose directive
   cannot be read — **When** its sitemap address is fetched, **Then** it answers "not found": the
   channel advertises no sitemap *(ruling OQ-7; an index naming no file is not a valid sitemap
   document)*.
6. **Given** a URL redirect rule that always redirects a live product address, **When** the sitemap
   is generated, **Then** that address is not listed; **Given** the rule is deleted, **Then** it is
   listed again (spec 213, FR-038).
7. **Given** a lazy ("visitor-dependent") redirect rule placed over a live public page, **When** the
   sitemap is generated, **Then** the page **is** listed (spec 213, ruling R2).
8. **Given** a category whose former spelling was recorded when its key was respelled, **When** the
   sitemap is generated, **Then** only the current effective address is listed (spec 214).
9. **Given** the CMS page chosen as the home page, **When** the sitemap is generated, **Then** it is
   listed once, as the home address, never at its slug address.
10. **Given** a module that contributes a new content type and does nothing about redirects, and a
    public redirect rule over one of its live addresses, **When** the sitemap is generated, **Then**
    that address is not listed — the redirect filter applies to every content type, not only to the
    ones that existed when this feature shipped (FR-028).
11. **Given** any channel, **When** every file of its sitemap is read, **Then** search pages are never
    listed, with or without a query — not `/search`, not `/search?q=…`, in no language — and no listed
    address carries a query string, so the catalogue appears only as `/catalog`, never as
    `/catalog?q=…` *(ruling OQ-13; FR-018)*.

---

### User Story 3 — The sitemap stays fresh without slowing anything down (Priority: P1)

A merchant edits a product's URL key, archives another, and publishes a blog post. Within minutes
the sitemap reflects each change, and the file that changed carries an accurate "last modified"
time, while serving the sitemap to a crawler never waits for a rebuild.

**Why this priority**: issue scope item 7, and the inline regeneration on request that exists today
does not survive a 500 000-product catalogue.

**Independent Test**: on a 500 000-product benchmark channel, change one product and measure the
time until its file reflects the change, the files re-rendered, and the latency of serving the index
and a product file during the rebuild.

**Acceptance Scenarios**:

1. **Given** a built sitemap, **When** one product's URL key changes, **Then** within 2 minutes the
   product file holding it lists the new address and not the old one, and only that file's
   last-modified time in the index changes.
2. **Given** a built sitemap, **When** a crawler fetches the index or any file while a rebuild is
   running, **Then** it receives the last complete version immediately.
3. **Given** a channel whose sitemap has never been built, **When** its sitemap address is fetched,
   **Then** the answer says "temporarily unavailable, retry later" and a build starts; it is never
   an empty sitemap presented as complete.
4. **Given** each URL entry, **Then** its last-modified time is the time the entity's own content
   last changed, not the time of generation or of the request; an entry whose modification time is
   not known carries none *(ruling OQ-5)*. **Given** a rebuild with no data change, **Then** no
   entry's last-modified time moves.
5. **Given** a change that is missed (for example a crash between a write and its notification),
   **Then** the sitemap is reconciled with the data within 6 hours regardless.
6. **Given** a rebuild is running, **When** an operator, a channel change or a crawler asks for
   another, **Then** another rebuild follows the running one; no request is lost, and repeated
   requests start one rebuild, not many.
7. **Given** a product import of 20 000 rows completes, **Then** the products it created or changed
   are reflected within the freshness bound, although an import announces no per-product change.
8. **Given** the operator chooses a different CMS page as the home page, **Then** the newly chosen page
   leaves the content-page file and the former home page enters it, within the freshness bound.
9. **Given** the generation process is stopped in the middle of a rebuild, **Then** the last complete
   sitemap is still served, the admin row shows the rebuild as interrupted, and a rebuild runs again
   without an operator's action.
10. **Given** a reconciliation over data that has not changed, **Then** no file is rewritten.
11. **Given** one channel's full rebuild is running for ten minutes, **When** a product on another
    channel changes, **Then** that channel's sitemap reflects it within 2 minutes.

---

### User Story 4 — Language alternates and product images are declared in the sitemap (Priority: P2)

For a page offered in several languages on the same channel, each sitemap entry declares the
page's other-language addresses, exactly as the page itself declares them in its head, so search
engines associate the language versions even before crawling them. Product entries also name the
product's main image.

**Why this priority**: improves international indexing and image discovery; not needed for the core
fix.

**Independent Test**: for one product, one category, one CMS page and one blog post in a
two-language channel, compare the alternates in the sitemap entry with the `hreflang` links in the
page head.

**Acceptance Scenarios**:

1. **Given** a product live in Polish and English, **When** the sitemap is generated, **Then** both
   its entries declare both language addresses (and `x-default` where the page head declares one),
   and the set equals the page head's alternates.
2. **Given** a product live only in Polish, **Then** its entry declares no English alternate.
3. **Given** a product with a main image that an anonymous visitor can fetch, **Then** its entries
   name that image's absolute public address *(ruling OQ-4)*; a product without a main image, or whose
   main image is not publicly reachable, names none; no gallery image other than the main one is
   ever named.
4. **Given** two sales channels that sell the same product on different hosts, **Then** neither
   channel's sitemap declares the other channel's addresses as alternates.
5. **Given** a product live in Polish and English, **Then** its two entries are in the same file of
   the same type — no file is per language *(ruling OQ-1)*.

---

### User Story 5 — The operator sees each sitemap file per channel (Priority: P2)

On the SEO screen, an operator sees one row per sales channel with its sitemap address, the state
of its sitemap (built, building, queued, failed, not built) and, expanded, every file the index
names with its type, URL count, size and last-modified time. The operator can preview or download
the index or any file and ask for a rebuild.

**Why this priority**: issue scope item 7; the current screen shows one URL count per channel.

**Independent Test**: open the SEO screen on a channel with three product files; expand it; preview
the second product file; ask for a rebuild and watch the state change.

**Acceptance Scenarios**:

1. **Given** a channel with a built sitemap, **When** the operator expands its row, **Then** every
   file the index names is listed with type, URL count, size and last-modified time, and the totals
   match the row.
2. **Given** the operator asks for a rebuild, **Then** the row shows the rebuild as queued, then
   building, then built, without blocking the screen, and a second request while one is queued does
   not queue another.
3. **Given** a rebuild fails, **Then** the row shows that it failed and when, and the last complete
   sitemap is still served.
4. **Given** two active channels whose storefront address resolves to the same host, **Then** both
   rows show a warning that only one of them can be advertised on that host.
5. **Given** the operator's interface language is Polish, **Then** every label, state and message of
   the section is in Polish.
6. **Given** a channel whose storefront address is configured neither per channel nor for the
   deployment, **When** the operator opens the section, **Then** the channel's row says "Storefront URL
   not set" and names the fix — set the channel's storefront address setting or the deployment's
   storefront address — and the server log carries a named warning for the channel *(ruling OQ-11)*.
7. **Given** crawlers have been fetching a channel's sitemap on a host other than the configured one
   (so they were told "temporarily unavailable"), **When** the operator opens the section, **Then** the
   channel's row says "Host header does not match", shows the host that was seen, the configured host
   and when it was last seen, and names the fix — the proxy in front of the storefront must forward
   the original `Host` — and the server log carries a named warning *(ruling OQ-11)*.
8. **Given** a rebuild failed because a switched-on module's content type has no source, **When** the
   operator opens the section, **Then** the channel's row shows the failure, names the missing content
   type and the module that should contribute it, and shows how old the sitemap still being served is;
   the server log carries the failure at error level *(ruling OQ-12)*.

---

### User Story 6 — Crawlers are pointed at the right sitemap on each host, and known addresses keep working (Priority: P1)

Each channel's `robots.txt` names that channel's own sitemap index on that channel's own host, and
`llms.txt` links it. The sitemap addresses search engines already know keep answering.

**Why this priority**: an index nobody is told about is not read; a sitemap address that starts
answering "not found" loses the merchant's Search Console history.

**Acceptance Scenarios**:

1. **Given** two channels on `shop.example.pl` and `shop.example.de`, **When** each host's
   `robots.txt` is fetched, **Then** each names `https://<its host>/sitemap.xml`.
2. **Given** a channel closed to anonymous visitors or forbidding indexing by default, **Then** its
   `robots.txt` names no sitemap.
3. **Given** a search engine that already knows `https://<host>/sitemap.xml`, **When** it fetches
   it after the upgrade, **Then** it receives the index (a valid sitemap index at the same address).
4. **Given** an integration that fetches the backend's `GET /api/v1/catalog/sitemap.xml`, **Then**
   it still answers `200` with a sitemap document for the request's channel — now the channel's
   sitemap index without the storefront-pages file *(ruling OQ-2, breaking)* — and "not found" for a
   channel that advertises no sitemap, as the storefront's address does; **Given** a custom
   storefront that proxied that address as a flat sitemap, **Then** the upgrade note tells it exactly
   what to add so the files the index names resolve on its host.
5. **Given** a channel whose storefront address is configured neither per channel nor for the
   deployment, **Then** it advertises no sitemap (its sitemap address answers "not found",
   `robots.txt` names none) and the admin row says why and how to fix it.
6. **Given** a sitemap address fetched on a host other than the one the channel's sitemap is
   stamped with, **Then** it answers "temporarily unavailable" and the mismatch is logged — it never
   lists another host's addresses.

---

### User Story 7 — Switching modules off (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the SEO module is switched off, **Then** the storefront serves no sitemap (its
   addresses answer "not found"), `robots.txt` names none, and the admin shows no sitemap surface
   *(ruling OQ-3)*; **Given** it is switched back on, **Then** the last built sitemap is served again
   and a rebuild is queued.
2. **Given** an operator about to switch the SEO module off, **When** they read its description on
   the platform modules screen (in English or Polish) or the module's documentation, **Then** they are
   told that the sitemap and the `Sitemap:` line go with it, so search engines lose the shop's
   sitemap-based discoverability — stated beside the existing warning that a `NOINDEX` channel becomes
   indexable again.
3. **Given** the Blog module is switched off, **Then** the index names no blog file from the next
   request on, every other file is unchanged, and no other type is rebuilt; **Given** a full rebuild
   or a reconciliation runs while it is off, **Then** the blog files are kept for its return.
4. **Given** the URL redirects module is switched off, **Then** the sitemap no longer omits any
   address on account of a redirect rule, within the freshness bound (spec 213: "the sitemaps MUST be
   as before this feature").
5. **Given** a module that contributes a content type is switched off and on again, **Then** nothing
   was deleted that the rebuild cannot restore, and switching it on re-renders only its own type.
6. **Given** the CMS module is switched off, **Then** the sitemap is still served, without the
   content-page file, and the SEO module stays on; the SEO screen offers no CMS page, and a CMS page's
   SEO metadata can be neither read, saved nor deleted until CMS is back, when it applies again.
7. **Given** a module that contributes a content type is on but its content type failed to register,
   **When** a rebuild runs, **Then** the rebuild fails, the last complete sitemap stays served, and the
   admin row names the missing type — no type's addresses silently disappear.

### Edge Cases

- A product file grows past the protocol limits through additions: it is split before it is served;
  no served file ever exceeds either limit.
- A single entity with so many languages and alternates that its entries alone would exceed 50 MB:
  impossible at the platform's limits on languages per channel; the renderer still refuses to emit an
  over-limit file and records the failure instead.
- A channel with no products: the index names no product file; it does not name an empty one.
- A channel whose storefront address is not configured: the channel advertises no sitemap (an
  address nobody configured is not one to advertise), and the admin row says why and names the two
  ways to configure it (FR-029).
- A sitemap address served on a host other than the one the sitemap is stamped with: "temporarily
  unavailable", logged (FR-029).
- An address longer than 2 048 characters: not listed, and logged (FR-017).
- A default robots directive that cannot be read: treated as forbidding indexing, as the robots
  answer already treats it (FR-025).
- Two content types listing the same address (an owner defect): listed once by every full pass, which
  logs it; between passes it may be listed twice for at most 6 hours.
- A channel's languages or language prefixes change, or its storefront address changes: the whole
  channel is rebuilt.
- A CMS page's parent is moved: every descendant's address changes and the content-page file is
  re-rendered.
- The backend is unreachable when a crawler fetches the storefront's sitemap: the storefront answers
  "temporarily unavailable, retry later", never an empty or partial index.
- An entity id appears twice in a source's answer (data race during a build): it is listed once.
- A content-type module that is installed but switched off during a rebuild: its files are kept, not
  served (FR-048).
- Very long URL keys and non-ASCII characters: every address is percent-encoded and XML-escaped.
- A product review is approved: the product's page changed, but no URL is added or removed; the
  entry's last-modified time follows the product, not its reviews (spec 215 keeps reviews on the
  product page, so there are no review URLs).
- SEO metadata edited in bulk (spec 216): no sitemap effect.

## Requirements *(mandatory)*

### Functional Requirements

**One source of truth**

- **FR-001**: Each sales channel MUST have exactly one sitemap, generated by the platform, which both
  the storefront's sitemap address and the backend's sitemap address lead to; the storefront MUST
  NOT enumerate products, categories, content pages or blog content itself.
- **FR-002**: The storefront MUST contribute only the **list** of its own fixed pages (home,
  catalogue, contact — never the search page, FR-018); the platform filters them like every other type (FR-028) and serves
  them as one "storefront pages" file of the index; the platform's files list every entity page.
- **FR-003**: The content files reachable from the storefront's and the backend's sitemap addresses
  for one channel MUST list identical URL sets.

**The index and its files**

- **FR-010**: The channel's sitemap address (`/sitemap.xml` on the channel's storefront host) MUST,
  for a channel that advertises a sitemap, answer a sitemap index naming one or more files per
  content type: products, categories, content
  pages, blog, storefront pages, and any type a later module contributes (spec 218's landing pages).
- **FR-011**: No file MAY hold more than 50 000 URLs or more than 50 MB uncompressed; the platform
  MUST split a type into numbered files well below those limits (target 10 000 URLs per file).
- **FR-012**: A type with nothing to list MUST NOT appear in the index.
- **FR-013**: Every file MUST be served on the channel's own storefront host, at the root of that
  host, so every URL it lists is within the protocol's location rules.
- **FR-014**: Each file's entry in the index MUST carry the time its content last changed.
- **FR-015**: Files MUST NOT be split per language *(ruling OQ-1)*: a type is split only by count, and
  an entity's language versions — with their `hreflang` alternates — are listed together, in one file.
- **FR-016**: URL entries MUST NOT carry change-frequency or priority values *(ruling OQ-5)*.
- **FR-017**: No address longer than 2 048 characters MAY be listed, as an entry or as an alternate;
  such an address is omitted and logged.
- **FR-018**: Search pages MUST never be listed, with or without a query: neither the bare search
  page (an empty search has no indexable content) nor any search result address *(ruling OQ-13)*. No
  listed address or alternate MAY carry a query string or a fragment — a listing page such as the
  catalogue is listed at its bare address only, never with a search query, filter, sort or page
  parameter; an entry that carries one is omitted and logged. The search page itself is not presented
  to crawlers as indexable either, so the sitemap and the page agree.

**What qualifies**

- **FR-020**: A product MUST be listed in a channel language if and only if, at generation time, it
  is a member of the channel, not archived or deleted, on in that channel language, inside its
  effective publication window, and admitted by its effective audience rule for an anonymous visitor
  — exactly the product page's own reachability.
- **FR-021**: A category MUST be listed if and only if it is a member of the channel **and** the
  storefront serves it (live, active, every ancestor active), at its effective address per channel
  language *(ruling OQ-6)*; no former or legacy spelling is ever listed.
- **FR-022**: A content page MUST be listed if and only if it is published, active and a member of
  the channel, in each language it has content in that the channel serves, at its full path in that
  language; the page chosen as the home page is represented by the home address only.
- **FR-023**: Blog content MUST be listed while the Blog module is present and the channel has blog
  routing: the blog index, every blog category, and every published post of the channel, at their
  addresses per language; tag pages and paginated listing pages are not listed *(ruling OQ-8)*.
- **FR-024**: An address that a **public** URL redirect rule in force on the channel would redirect
  MUST NOT be listed; a live public page that is also a visitor-dependent rule's source MUST be listed
  (`specs/213-url-redirects/` FR-038, ruling R2). No sitemap MAY reveal where a visitor-dependent rule
  sits.
- **FR-025**: A channel closed to anonymous visitors, or whose default robots directive forbids
  indexing — or cannot be read — MUST advertise no sitemap: both sitemap addresses answer "not found"
  and `robots.txt` names none *(ruling OQ-7: no sitemap is advertised; an index naming no file is not
  a valid sitemap document, so "not found" is how that outcome is answered)*.
- **FR-026**: The listing MUST be able to exclude an individual page marked "noindex" once per-page
  robots directives exist (#2689), without a change to the index, file or serving design.
- **FR-027**: Every listed URL MUST be the page's canonical address on the channel's storefront host,
  under the language's path prefix (none for the unprefixed default language).
- **FR-028**: The URL-source filters of `specs/213-url-redirects/` (no redirect source is listed;
  only **public** rules are considered — FR-024), the channel gate (FR-025), the per-page indexability
  step (FR-026) and de-duplication MUST be applied **centrally**, by the platform's sitemap pipeline,
  to the entries of **every** content type, after the type's own answer and before rendering. No
  content type applies them itself, none can bypass them, and a newly contributed type is filtered
  with no code of its own. The storefront's fixed pages (FR-002) pass the same filters.
- **FR-029**: A channel's sitemap MUST be advertised only on a configured storefront address (the
  channel's own storefront address setting, or the deployment-wide one); a channel with neither
  advertises no sitemap, as in FR-025. A sitemap address served on a host other than the one the
  channel's files are stamped with MUST answer "temporarily unavailable" and log the mismatch, never
  another host's addresses.

**Entry details**

- **FR-030**: An entry's last-modified time MUST be the entity's real modification time as its owner
  records it *(ruling OQ-5)*: never the generation time, the request time or any other "now", and
  never substituted when unknown — an entry with no known time carries none. The storefront-pages file
  carries none. A rebuild with no data change MUST NOT move any entry's time.
- **FR-031**: Each entry of a page offered in more than one language on the channel MUST declare its
  language alternates — the same set, `x-default` included, that the page's head declares; alternates
  never cross sales channels.
- **FR-032**: Each product entry MUST name the product's **main** image only, as an **absolute** URL,
  and only when that image is publicly reachable by an anonymous visitor *(ruling OQ-4)*; otherwise it
  names none. No other gallery image is named, and no other built-in type carries image entries.

- **FR-033**: Every content type MUST state where its entries' modification time comes from (for the
  built-in types: products, categories, content pages, blog index, blog categories and blog posts),
  and that source MUST be covered by a test of that type.

**Freshness and generation**

- **FR-040**: Serving the index or a file MUST NOT wait for generation; the last complete version is
  served while a newer one is built.
- **FR-041**: A change to an entity that alters what a file lists or any listed entry MUST be
  reflected within 2 minutes, by re-rendering only the files that hold the entity, or the whole type
  when the change does not name entities (a bulk import, a change of the page chosen as home). A
  publication window opening or closing is reflected within 7 minutes: the catalogue notices a
  crossed window bound within 5 minutes, and the 2-minute bound follows.
- **FR-042**: A channel-wide change MUST be reflected within 2 minutes plus the duration of one pass
  over the channel's sitemap (SC-002 bounds a full pass: 10 minutes at 500 000 products in 3
  languages); bursts of such changes coalesce into one pass. The changes are: its languages or
  language prefixes, its storefront address, and a URL redirect rule change. A change of its default
  robots directive or of its anonymous access takes effect on the next request, since whether a
  channel advertises a sitemap is decided when serving. (The event that carries each change:
  `research.md` R-4.)
- **FR-043**: Every channel's sitemap MUST be fully reconciled with the data at least every 6 hours.
- **FR-044**: A channel never built MUST answer "temporarily unavailable" with a retry hint and start
  a build; repeated requests MUST start one build, and the requests a crawler can cause MUST be
  rate-limited.
- **FR-045**: A rebuild MUST replace the served version atomically: a crawler never receives an
  index that names files from two different builds that disagree, and no entity is listed in two
  files.
- **FR-046**: A cache in front of the sitemap MUST NOT be able to pair an index with file content it
  did not name: files are revalidated on every use, and every file an index named in the last 5
  minutes keeps answering after a rebuild replaced it.
- **FR-047**: No request for a rebuild — from the operator, a channel change, the reconciliation or a
  crawler — MAY be lost: a request that arrives while a rebuild runs is honoured by a rebuild after it.
  An interrupted rebuild MUST leave the last complete sitemap served and MUST be retried without an
  operator's action. A rebuild that has lost its turn — superseded by another while still running —
  MUST NOT change, delete or record anything.
- **FR-067**: A rebuild of one channel MUST NOT delay another channel's entity changes past FR-041.
- **FR-048**: A rebuild MUST NOT remove the files of a content type whose module is installed but
  switched off (they are kept, not served), MUST remove those of a module no longer in the
  deployment, and MUST fail — keeping the last complete sitemap served and naming the type — when a
  switched-on module's content type has no source.
- **FR-049**: A reconciliation over unchanged data MUST rewrite no file; only a change of the
  channel's address, languages or language prefixes, or a re-split of a type, produces a whole new
  copy of the channel's sitemap.

**Discovery and migration**

- **FR-050**: A channel's `robots.txt` MUST name the absolute address of that channel's sitemap index
  on the channel's storefront host, and MUST name none when FR-025 or FR-029 applies or the SEO module
  is off.
- **FR-051**: A channel's `llms.txt` MUST link the same address.
- **FR-052**: The storefront's `/sitemap.xml` MUST keep answering at the same address, as the index.
- **FR-053**: The backend's `GET /api/v1/catalog/sitemap.xml` MUST keep answering `200` for the
  request's channel when it advertises a sitemap, as the same index without the storefront-pages file,
  which only the storefront's address includes *(ruling OQ-2)*; for a channel that advertises none
  (FR-025, FR-029) it MUST answer "not found", as the storefront's address does.
- **FR-054**: The upgrade note MUST state the changed addresses' new meaning, that resubmitting the
  sitemap is optional, and — marked **Breaking** — the custom-storefront case: a storefront that
  proxied `GET /api/v1/catalog/sitemap.xml` as a flat sitemap now receives an index whose files live
  at the root of its own host, and the note MUST say how to adapt (serve those file addresses by
  proxying the backend's file route, or render the index itself from the backend's sitemap manifest)
  *(ruling OQ-2)*. It MUST also state the precondition of FR-029 (configure each channel's storefront
  address, or the deployment's), and give storefronts scaffolded before this release an adoption
  list: the files to delete, copy and edit, and what such a storefront serves until it adopts.

**Admin**

- **FR-060**: The SEO screen MUST show, per active channel: sitemap address, address source, state
  (not built, queued, building, built, failed — with the reason, "interrupted" included), whether the
  sitemap is advertised and if not why, last complete build time, total URLs and size, and, expanded,
  every file with type, URL count, size, last-modified time and whether it is withheld because its
  module is off.
- **FR-061**: The operator MUST be able to preview and download the index and each file, and request
  a rebuild; a rebuild request MUST return at once and MUST NOT queue a duplicate.
- **FR-062**: The screen MUST warn when two active channels resolve to the same storefront host.
- **FR-063**: The section MUST be gated by the permission that gates it today, reachable through the
  existing "Open SEO" command-palette action (with "sitemap index" among its keywords), and fully
  translated in English and Polish.
- **FR-064**: For a channel that advertises no sitemap because no storefront address is configured
  (FR-029), the screen MUST show the state "Storefront URL not set" with its fix (set the channel's
  storefront address setting, or the deployment-wide storefront address), and the server MUST log a
  named warning event for the channel *(ruling OQ-11)*.
- **FR-065**: When the sitemap has been requested on a host other than the channel's configured one
  (FR-029), the platform MUST record it — the host seen, when it was last seen, and when a matching
  request was last seen — and the screen MUST show the state "Host header does not match" with the
  configured host, the host seen, the time and the fix (the proxy in front of the storefront must
  forward the original `Host`); the server MUST log a named warning event. The state clears once
  requests on the configured host are seen again and none on another host for one hour; with no
  later request on the configured host it stands for 24 hours. A mismatch recorded while another
  storefront host was configured is not reported once the configured host changes. Recording it
  MUST never change what any request is answered *(ruling OQ-11; the one-hour clearance and the
  configured-host rule are the coordinator's ruling of 2026-12-25, after a correctly fixed proxy
  kept showing the mismatch for a day)*.
- **FR-066**: A failed rebuild MUST be shown per channel with its reason code; when the reason is a
  missing source (FR-048), the screen MUST name the content type and the contributing module, and it
  MUST show the age of the sitemap still being served. The failure MUST be logged at error level as a
  named event *(ruling OQ-12)*.

**Off-state**

- **FR-070**: With the SEO module off, the sitemap addresses MUST answer "not found", `robots.txt`
  MUST name no sitemap, the admin MUST show no sitemap surface, and no generation work MAY run.
  Built data is kept; switching the module on serves it again and queues a rebuild.
- **FR-071**: With a contributing module off (Blog, or a later one), its type MUST disappear from the
  index from the next request, with no rebuild of anything; its files are kept (FR-048). Switching it
  back on MUST re-render only its own type.
- **FR-072**: With the URL redirects module off, no address MAY be omitted on account of a redirect
  rule, within the bound of FR-042 (switching it on or off counts as a URL redirect rule change).
- **FR-073**: The SEO module's documentation, in English and Polish, MUST warn in its off-state
  section, beside the existing warning that a `NOINDEX` channel becomes indexable again, that switching
  the module off now also withdraws every channel's sitemap and `Sitemap:` line, which removes the
  shop's sitemap-based discoverability *(ruling OQ-3)*.
- **FR-074**: The SEO module's description on the platform modules screen (the activation control),
  in English and Polish, MUST say the same: switching it off withdraws the sitemap and removes
  discoverability *(ruling OQ-3)*.
- **FR-075**: With the CMS module off, the SEO module MUST stay on and the sitemap MUST still be
  served, without the content-page type (FR-071); only CMS pages' metadata is unavailable — reading,
  saving and deleting a CMS page's SEO metadata answer as for an unknown page, the screen does not
  offer CMS pages, and stored metadata is kept for the module's return.

**Extensibility**

- **FR-080**: A module that owns indexable pages MUST be able to contribute a content type to the
  sitemap without **any** change to the SEO module, the shared sitemap contracts or the storefront.
- **FR-081**: The content types of the sitemap MUST come from a **declared registry** to which each
  owning module contributes its type — what it lists, and when its listing changed. There MUST be no
  hand-kept list of types or of change announcements anywhere (not in the SEO module, the shared
  contracts, the storefront or the admin); a contributed type appears in the index, is kept fresh, is
  withheld while its module is off and is filtered (FR-028) with no edit outside its own module. Spec
  218's landing pages and later types plug in this way.
- **FR-082**: A contributed type's labels on the admin screen MAY be added later; until then the type
  is shown by its code, and nothing else about it depends on a label.

**Documentation**

- **FR-090**: The SEO module page MUST describe the index, the files, the qualification rules, the
  freshness bounds, the off-state and the custom-storefront contract, in English and Polish; the
  catalogue, CMS, blog and sales-channel pages MUST be corrected where they describe the sitemap.

### Key Entities

- **Sitemap index (per channel)**: the list of the channel's files, each with an address and a
  last-changed time; the address crawlers are given.
- **Sitemap file**: one content type's numbered part for one channel — the URL entries it holds,
  their count, its size, the time its content last changed, the build it belongs to and the module
  that contributed it.
- **Sitemap build state (per channel)**: which build is served (and which one was served just
  before, while it still answers), whether a rebuild or a refresh is requested, running or failed,
  and when the last one completed.
- **Sitemap source**: a module's contribution of one content type to the declared registry — how to
  enumerate its listable pages on a channel, and the notice it gives when what it lists has changed.
  The registry is the only place types come from (FR-081).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a channel with 500 000 anonymously visible products in 3 languages, 100 % of those
  1 500 000 product addresses are listed, each exactly once, and no file exceeds 50 000 URLs or 50 MB.
- **SC-002**: On that channel a full build completes within 10 minutes. The build holds at most 256 MB
  of live memory (measured after a forced collection), and with the heap limited to 1 GB the worker
  process grows by at most 512 MB. Measured: 60 MB live; 385 MB of process growth under
  `--max-old-space-size=1024`, and 1.7 GB under Node's default heap limit.
- **SC-003**: A single-entity change is reflected in the served sitemap within 2 minutes (95th
  percentile) and re-renders no more than the files holding that entity.
- **SC-004**: The index is served in under 100 ms and a 10 000-URL file in under 500 ms at the 95th
  percentile at the backend, including while a build runs.
- **SC-005**: Zero listed URLs answer anything other than `200` to an anonymous request in the
  fixture of User Story 2; zero restricted, archived, out-of-window, inactive, non-member, redirected
  or legacy-spelled addresses are listed.
- **SC-006**: The URL sets reachable from the storefront's and the backend's sitemap addresses of a
  channel are identical.
- **SC-007**: For each entity type, the alternates of a listed entry equal the page head's alternates
  restricted to the language versions the sitemap lists (a version omitted by a filter, such as a
  redirect rule over it, is in the page head and not in the sitemap).
- **SC-008**: After the upgrade, on a channel that advertises a sitemap, the addresses `/sitemap.xml`
  (storefront) and `/api/v1/catalog/sitemap.xml` (backend) answer `200` with a document that validates
  against the sitemaps.org schema; on a channel that advertises none, both answer `404`.
- **SC-009**: A reconciliation of an unchanged 500 000-product channel writes no file, and the
  steady-state storage of a channel's sitemap is one copy of it.

## Assumptions

- The protocol limits are those of sitemaps.org and the major search engines: 50 000 URLs and 50 MB
  uncompressed per file, 50 000 files per index.
- "Visible to an anonymous visitor" is exactly what the product page, category page, content page and
  blog page already decide for a visitor without a session; this feature reuses those decisions.
- A deployment that runs the platform's queue workers runs the sitemap worker; a composition with no
  queue connection (tests, a single-process development setup) builds a channel's sitemap on the
  request that finds none, and rebuilds it on the request that finds it older than 6 hours or changed
  since, as today.
- Every advertised channel has a configured storefront address (FR-029); the upgrade note asks for it.
- A storefront scaffolded before this release keeps its own sitemap until it adopts the reference
  storefront's files (FR-054).
- Category membership vs storefront visibility (#2680) may later change which categories the
  storefront serves; FR-021 then follows without a sitemap change.

## Out of scope

- Per-page robots directives (#2689) — FR-026 leaves the seam.
- Filter-combination landing pages (#2668, spec 218) — FR-080 leaves the slot.
- Alternates across sales channels (international targeting between separate channel hosts).
- News, video or image-only sitemaps; compressed (`.xml.gz`) files.
- Pinging search engines (the ping endpoints are retired by the major engines).
- Fixing #2680 itself.

## Owner rulings

Recorded 2026-12-17, made on the owner's behalf; the owner asked for breaking changes to be made now,
while adoption is low. Each ruling keeps the alternatives that were considered. Tasks that implement a
ruling keep their `[OQ-n]` tag in `tasks.md` for traceability; none is blocked.

- **OQ-1 — Split files per language as well as per type?** **Ruling: no** (as recommended). Split by
  type and chunk by count; a page's language versions and their `hreflang` alternates are listed
  together, in one file (FR-015). Hreflang alternates work best when a page's language versions are
  listed together; Search Console already reports per index file, and a per-language split multiplies
  files without a crawling benefit. *Alternative considered*: `sitemap-products-pl-1.xml` etc., for
  per-language coverage reports.
- **OQ-2 — What does the backend's `GET /api/v1/catalog/sitemap.xml` answer?** **Ruling: the same
  index** the storefront serves for that channel, without the storefront-pages file, which only the
  storefront's address includes (as recommended; FR-053). This is **breaking**: the upgrade note names the
  custom-storefront proxy case and says how to adapt (FR-054). *Alternative considered*: keep it as a
  flat document of the first 50 000 URLs — a second, capped implementation, which is what this feature
  removes.
- **OQ-3 — With the SEO module off, is there any sitemap?** **Ruling: no** (as recommended) — the
  addresses answer "not found" and `robots.txt` names none (Principle XVII: the module that owns the
  sitemap is off; FR-050, FR-070). Today the storefront's own sitemap survives SEO being off, so the
  ruling adds two obligations: the module documentation warns, beside the existing `NOINDEX` warning,
  that switching SEO off now also removes discoverability (FR-073, English and Polish), and the
  module's description on the activation control says so (FR-074, English and Polish). *Alternative
  considered*: the storefront keeps a fallback sitemap of its fixed pages only.
- **OQ-4 — Image entries?** **Ruling: the product's main image only** (as recommended), with an
  **absolute** URL, and only when the image is publicly reachable (FR-032). *Alternatives considered*:
  none at all; every gallery image (costlier to read at 500 000 products, little added value).
- **OQ-5 — Keep `<changefreq>` and `<priority>`?** **Ruling: drop both** (as recommended; FR-016); the
  major engines ignore them and they are invented values today. **Keep `<lastmod>` and make it
  truthful**: the entity's real modification time, never "now" (FR-030), with a stated data source and
  a test for each content type (FR-033). *Alternative considered*: keep the current fixed values.
- **OQ-6 — Which categories are listed?** **Ruling: the intersection** — members of the channel that
  the storefront serves (FR-021). It is today's backend rule plus reachability, it never lists a page
  that does not open, and it stays right whichever way #2680 aligns the storefront. *Alternative
  considered*: every category the storefront serves, as `specs/214-category-url-keys/` OQ-2 lets the
  storefront do today — would list categories the operator removed from the channel.
- **OQ-7 — A channel whose default robots forbids indexing?** **Ruling: no sitemap is advertised —
  both sitemap addresses answer `404` and `robots.txt` carries no `Sitemap:` line**, like a closed
  channel (FR-025, FR-050). Restated by the owner on 2026-12-17: an index naming no file is invalid
  under the sitemaps.org schema (`siteindex.xsd` requires at least one `<sitemap>`), so "not found" is
  how the absence is answered. *Alternatives considered*: list as normal and let the page directive
  decide — a sitemap of pages that each say "do not index" is contradictory; an empty index (this
  ruling's first wording) — schema-invalid.
- **OQ-8 — Which blog pages?** **Ruling: the blog index, the blog categories and the published
  posts**; **no** tag pages and **no** `?page=N` listing pages (FR-023). Today only the latest posts are
  listed. *Alternative considered*: include tag pages.

### Owner rulings on the review's consequences (2026-12-17)

Ruled on the owner's behalf on 2026-12-17, on the questions the architecture review of PR #2696 left
for the owner (`research.md` R-21 records how each is carried).

- **OQ-9 — `seo`'s edge on `cms`?** **Ruling: `degrades-without`** on `cmsPageReadPort`; switching CMS
  off keeps SEO and the sitemap on, without the content-page type (FR-075). *Alternative considered*:
  keep the binding edge and extend the off-state warning to the CMS module.
- **OQ-10 — Freshness bound of a channel-wide change?** **Ruling: 2 minutes plus one pass over the
  channel** (FR-042; ≤ 10 minutes at 500 000 products in 3 languages). *Alternative considered*: a
  flat 2 minutes, which a full pass at that size cannot meet.
- **OQ-11 — No configured storefront address, or a host mismatch?** **Ruling: no sitemap and no
  `Sitemap:` line without a configured address; "temporarily unavailable" on a host mismatch —
  accepted on condition that both states are visible.** The admin screen shows each per channel with
  its reason and fix ("Storefront URL not set" → set the channel's storefront address setting or
  `STOREFRONT_BASE_URL`; "Host header does not match" → the proxy must forward `Host`), and the server
  log names the state. A "temporarily unavailable" answer to crawlers that nobody sees in the admin
  would go unnoticed for weeks, so the storefront's mismatch MUST reach the admin (FR-029, FR-064,
  FR-065). *Alternative considered*: advertise the fallback address as today.
- **OQ-12 — Rebuild when a switched-on module's type has no source?** **Ruling: the rebuild fails and
  the last complete sitemap stays served — accepted on condition that the failure is visible**: the
  admin screen shows it per channel, naming the missing type and contributing module and the age of
  the served sitemap, and the failure is logged at error level (FR-048, FR-066). *Alternative
  considered*: drop the type and publish without it.
- **OQ-7 restated** — see OQ-7 above: no sitemap advertised is carried as `404` plus no `Sitemap:` line.
- **OQ-13 — Search pages in the sitemap?** (from the scope of `specs/218-filter-landing-pages/` ruling
  OQ-2). **Ruling: never listed, with or without a query** — an empty search page has no indexable
  content (FR-018). The fixed pages the storefront names lose `/search`. **Consequence, confirmed by
  the owner (2026-12-17)**: the search page declares `noindex, follow` in **every** state — bare and
  with a query — with **no canonical and no language alternates**, and `llms.txt` no longer names it.
  There is no `check-estate` exception for it. That robots answer is **route-declared** by the search
  page itself (this feature's PR-4) and is **not settings-driven**: no setting can make a search page
  indexable. The setting of `specs/218-filter-landing-pages/` PR-9 covers only the filter threshold of
  the `/c/<slug>` and `/catalog` listings; 218 has no search-results setting. *Alternative
  considered*: list the bare `/search` and rely on the page directive for queries — a sitemap entry
  for a page with nothing to index.

**Added with the rulings** (same date, same authority):

- The sitemap's content types are a **declared registry**: a module contributes a source, and there is
  no hand-kept list of types or change events anywhere, so spec 218's landing pages and later types plug
  in without an edit to this feature's code (FR-080, FR-081, FR-082).
- The URL-source filters of `specs/213-url-redirects/` (no redirect sources; public rules only) are
  applied centrally to every source, never per source (FR-028).
- The overlap with `specs/213-url-redirects/` tasks T060/T062 (both adapt the storefront's
  `app/sitemap.ts`, which this feature deletes) is settled in `tasks.md` § *Coordination* and task
  T055a; spec 213's files are not edited by this feature.

## Applied after the architecture review of PR #2696 (2026-12-17)

No ruling was reopened. Within the rulings, the review changed:

- **No lost rebuilds** (B1): requests are durable and a request during a rebuild is honoured after it
  (FR-044, FR-047; US3-6, US3-9).
- **Unknown is not missing** (B2): a rebuild keeps the files of a switched-off module's type and fails
  when a switched-on module's type has no source (FR-048; US7-3, US7-7).
- **No empty index** (S1): "no sitemap advertised" is answered "not found" at both addresses (FR-025,
  FR-053, SC-008; OQ-7 as restated).
- **No unconfigured or foreign host** (S2): FR-029, US6-5, US6-6.
- **The storefront's pages are filtered too** (S3): FR-002, FR-028.
- **Stated freshness bounds** (S4): FR-041, FR-042, US2-3, US3-7, US3-8.
- **Steady storage, no rewrite without a change** (S6): FR-049, SC-009, US3-10.
- **Caches cannot mix builds** (S7): FR-046.
- **`cms` off keeps the sitemap** (S8): FR-075, US7-6.
- **Contributor on/off** (S10): FR-071.
- **Adoption by scaffolded storefronts** (S12) and the address precondition (S2): FR-054.
- **Re-review** (same date): a superseded rebuild changes nothing (NF-1, FR-047); no change is
  stranded between passes (NF-2); every CMS-page metadata path follows CMS off (NF-3, FR-075, US7-6);
  one channel's rebuild does not hold back another's freshness (NF-4, FR-067, US3-11); a pages file
  left empty by the filter is not named (FR-012).
- **Smaller items**: unreadable robots (N1, FR-025), over-long addresses (N2, FR-017), SC-007 qualified
  (N3), cross-type duplicates (N4, edge cases), US7 scenario order and FR-033 placement (N11).
