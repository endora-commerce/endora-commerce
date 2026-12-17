# Feature Specification: Sitemap index per sales channel, split by type, without the 5 000-product cap

**Feature Branch**: `feat/217-sitemap-index`
**Created**: 2026-12-17
**Status**: Draft — approved for design by the owner on 2026-12-17; owner questions recorded below
with recommendations, and the design proceeds on the recommendations.
**Input**: GitHub issue #2667 ("Sitemap index per channel, split by type, without the 5 000-product
cap"). Related: #2666 → `specs/213-url-redirects/` (redirect sources never in a sitemap),
`specs/214-category-url-keys/` (category addresses per channel × language), #2680 (category
visibility vs `sales_channel_categories`), #2689 (per-page robots `noindex`, future),
`specs/215-product-reviews/` (no separate review URLs), `specs/216-seo-metadata-import-export/`
(no sitemap effect), #2668 → spec 218 (filter-combination landing pages, future).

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
   the product appears in the sitemap within the freshness bound of User Story 3.
4. **Given** a sales channel closed to anonymous visitors, **When** its sitemap address is fetched,
   **Then** the index names no file.
5. **Given** a sales channel whose default robots directive forbids indexing, **When** its sitemap
   address is fetched, **Then** the index names no file *(ruling OQ-7)*.
6. **Given** a URL redirect rule that always redirects a live product address, **When** the sitemap
   is generated, **Then** that address is not listed; **Given** the rule is deleted, **Then** it is
   listed again (spec 213, FR-038).
7. **Given** a lazy ("visitor-dependent") redirect rule placed over a live public page, **When** the
   sitemap is generated, **Then** the page **is** listed (spec 213, ruling R2).
8. **Given** a category whose former spelling was recorded when its key was respelled, **When** the
   sitemap is generated, **Then** only the current effective address is listed (spec 214).
9. **Given** the CMS page chosen as the home page, **When** the sitemap is generated, **Then** it is
   listed once, as the home address, never at its slug address.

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
   last changed, not the time of generation; an entry whose modification time is not known carries
   none.
5. **Given** a change that is missed (for example a crash between a write and its notification),
   **Then** the sitemap is reconciled with the data within 6 hours regardless.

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
3. **Given** a product with a main image, **Then** its entries name that image's public address
   *(ruling OQ-4)*; a product without one names none.
4. **Given** two sales channels that sell the same product on different hosts, **Then** neither
   channel's sitemap declares the other channel's addresses as alternates.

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
   it still answers `200` with a sitemap document for the request's channel *(ruling OQ-2)*.

---

### User Story 7 — Switching modules off (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the SEO module is switched off, **Then** the storefront serves no sitemap (its
   addresses answer "not found"), `robots.txt` names none, and the admin shows no sitemap surface
   *(ruling OQ-3)*; **Given** it is switched back on, **Then** the last built sitemap is served again
   and a rebuild is queued.
2. **Given** the Blog module is switched off, **Then** the index names no blog file from the next
   request on, and every other file is unchanged.
3. **Given** the URL redirects module is switched off, **Then** the sitemap no longer omits any
   address on account of a redirect rule, within the freshness bound (spec 213: "the sitemaps MUST be
   as before this feature").
4. **Given** a module that contributes a content type is switched off and on again, **Then** nothing
   was deleted that the rebuild cannot restore.

### Edge Cases

- A product file grows past the protocol limits through additions: it is split before it is served;
  no served file ever exceeds either limit.
- A single entity with so many languages and alternates that its entries alone would exceed 50 MB:
  impossible at the platform's limits on languages per channel; the renderer still refuses to emit an
  over-limit file and records the failure instead.
- A channel with no products: the index names no product file; it does not name an empty one.
- A channel whose storefront address is not configured: URLs are stamped with the deployment's
  fallback address, exactly as today, and the admin row shows which source the address came from.
- A channel's languages or language prefixes change, or its storefront address changes: the whole
  channel is rebuilt.
- A CMS page's parent is moved: every descendant's address changes and the content-page file is
  re-rendered.
- The backend is unreachable when a crawler fetches the storefront's sitemap: the storefront answers
  "temporarily unavailable, retry later", never an empty or partial index.
- An entity id appears twice in a source's answer (data race during a build): it is listed once.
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
- **FR-002**: The storefront MUST contribute only its own fixed pages (home, catalogue, search,
  contact) as one "storefront pages" file of the index; the platform's files list every entity
  page.
- **FR-003**: The content files reachable from the storefront's and the backend's sitemap addresses
  for one channel MUST list identical URL sets.

**The index and its files**

- **FR-010**: The channel's sitemap address (`/sitemap.xml` on the channel's storefront host) MUST
  answer a sitemap index naming one or more files per content type: products, categories, content
  pages, blog, storefront pages, and any type a later module contributes (spec 218's landing pages).
- **FR-011**: No file MAY hold more than 50 000 URLs or more than 50 MB uncompressed; the platform
  MUST split a type into numbered files well below those limits (target 10 000 URLs per file).
- **FR-012**: A type with nothing to list MUST NOT appear in the index.
- **FR-013**: Every file MUST be served on the channel's own storefront host, at the root of that
  host, so every URL it lists is within the protocol's location rules.
- **FR-014**: Each file's entry in the index MUST carry the time its content last changed.
- **FR-015**: Files MUST NOT be split per language *(ruling OQ-1)*; an entity's language versions are
  listed together.
- **FR-016**: URL entries MUST NOT carry change-frequency or priority values *(ruling OQ-5)*.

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
  (spec 213 FR-038, ruling R2). No sitemap MAY reveal where a visitor-dependent rule sits.
- **FR-025**: A channel closed to anonymous visitors, or whose default robots directive forbids
  indexing, MUST answer an index naming no file *(ruling OQ-7)*.
- **FR-026**: The listing MUST be able to exclude an individual page marked "noindex" once per-page
  robots directives exist (#2689), without a change to the index, file or serving design.
- **FR-027**: Every listed URL MUST be the page's canonical address on the channel's storefront host,
  under the language's path prefix (none for the unprefixed default language).

**Entry details**

- **FR-030**: An entry's last-modified time MUST be the time the entity's own content last changed
  as its owner records it; never the generation time. The storefront-pages file carries none.
- **FR-031**: Each entry of a page offered in more than one language on the channel MUST declare its
  language alternates — the same set, `x-default` included, that the page's head declares; alternates
  never cross sales channels.
- **FR-032**: Each product entry MUST name the product's main public image, when it has one *(ruling
  OQ-4)*; no other type carries image entries.

**Freshness and generation**

- **FR-040**: Serving the index or a file MUST NOT wait for generation; the last complete version is
  served while a newer one is built.
- **FR-041**: A change to an entity that alters what a file lists or any listed entry MUST be
  reflected within 2 minutes, by re-rendering only the files that hold the entity, or the whole type
  when the change does not name entities.
- **FR-042**: A channel-wide change — its languages or prefixes, its storefront address, its default
  robots directive, its anonymous access, a URL redirect rule change, or a contributing module being
  switched on or off — MUST rebuild the channel's sitemap within 2 minutes.
- **FR-043**: Every channel's sitemap MUST be fully reconciled with the data at least every 6 hours.
- **FR-044**: A channel never built MUST answer "temporarily unavailable" with a retry hint and start
  a build.
- **FR-045**: A rebuild MUST replace the served version atomically: a crawler never receives an
  index that names files from two different builds that disagree.

**Discovery and migration**

- **FR-050**: A channel's `robots.txt` MUST name the absolute address of that channel's sitemap index
  on the channel's storefront host, and MUST name none when FR-025 applies or the SEO module is off.
- **FR-051**: A channel's `llms.txt` MUST link the same address.
- **FR-052**: The storefront's `/sitemap.xml` MUST keep answering at the same address, as the index.
- **FR-053**: The backend's `GET /api/v1/catalog/sitemap.xml` MUST keep answering `200` for the
  request's channel, as the same index without the storefront-pages file, which only the storefront
  renders *(ruling OQ-2)*.
- **FR-054**: The upgrade note MUST state the changed addresses' new meaning, what a custom
  storefront must add to serve the files, and that resubmitting the sitemap is optional.

**Admin**

- **FR-060**: The SEO screen MUST show, per active channel: sitemap address, address source, state
  (not built, queued, building, built, failed), last complete build time, total URLs and size, and,
  expanded, every file with type, URL count, size and last-modified time.
- **FR-061**: The operator MUST be able to preview and download the index and each file, and request
  a rebuild; a rebuild request MUST return at once and MUST NOT queue a duplicate.
- **FR-062**: The screen MUST warn when two active channels resolve to the same storefront host.
- **FR-063**: The section MUST be gated by the permission that gates it today, reachable through the
  existing "Open SEO" command-palette action (with "sitemap index" among its keywords), and fully
  translated in English and Polish.

**Off-state**

- **FR-070**: With the SEO module off, the sitemap addresses MUST answer "not found", `robots.txt`
  MUST name no sitemap, the admin MUST show no sitemap surface, and no generation work MAY run.
  Built data is kept; switching the module on serves it again and queues a rebuild.
- **FR-071**: With a contributing module off (Blog, or a later one), its type MUST disappear from the
  index from the next request, without a rebuild of the other types.
- **FR-072**: With the URL redirects module off, no address MAY be omitted on account of a redirect
  rule (FR-042 rebuilds).

**Extensibility**

- **FR-080**: A module that owns indexable pages MUST be able to contribute a content type to the
  sitemap without a change to the SEO module beyond registering the events it announces changes with.

**Documentation**

- **FR-090**: The SEO module page MUST describe the index, the files, the qualification rules, the
  freshness bounds, the off-state and the custom-storefront contract, in English and Polish; the
  catalogue, CMS, blog and sales-channel pages MUST be corrected where they describe the sitemap.

### Key Entities

- **Sitemap index (per channel)**: the list of the channel's files, each with an address and a
  last-changed time; the address crawlers are given.
- **Sitemap file**: one content type's numbered part for one channel — the URL entries it holds,
  their count, its size, the time its content last changed, and the build it belongs to.
- **Sitemap build state (per channel)**: which build is served, whether one is queued, running or
  failed, and when the last one completed.
- **Sitemap source**: a module's description of one content type — how to enumerate its listable
  pages on a channel and which change announcements affect it.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a channel with 500 000 anonymously visible products in 3 languages, 100 % of those
  1 500 000 product addresses are listed, each exactly once, and no file exceeds 50 000 URLs or 50 MB.
- **SC-002**: On that channel a full build completes within 10 minutes and adds no more than 256 MB to
  the worker's peak memory.
- **SC-003**: A single-entity change is reflected in the served sitemap within 2 minutes (95th
  percentile) and re-renders no more than the files holding that entity.
- **SC-004**: The index is served in under 100 ms and a 10 000-URL file in under 500 ms at the 95th
  percentile at the backend, including while a build runs.
- **SC-005**: Zero listed URLs answer anything other than `200` to an anonymous request in the
  fixture of User Story 2; zero restricted, archived, out-of-window, inactive, non-member, redirected
  or legacy-spelled addresses are listed.
- **SC-006**: The URL sets reachable from the storefront's and the backend's sitemap addresses of a
  channel are identical.
- **SC-007**: For each entity type, the alternates of a listed entry equal the page head's alternates.
- **SC-008**: After the upgrade, the addresses `/sitemap.xml` (storefront) and
  `/api/v1/catalog/sitemap.xml` (backend) answer `200` with a valid sitemap document.

## Assumptions

- The protocol limits are those of sitemaps.org and the major search engines: 50 000 URLs and 50 MB
  uncompressed per file, 50 000 files per index.
- "Visible to an anonymous visitor" is exactly what the product page, category page, content page and
  blog page already decide for a visitor without a session; this feature reuses those decisions.
- A deployment that runs the platform's queue workers runs the sitemap worker; a composition with no
  queue connection (tests, a single-process development setup) builds a channel's sitemap on the
  request that finds none, as today.
- Category membership vs storefront visibility (#2680) may later change which categories the
  storefront serves; FR-021 then follows without a sitemap change.

## Out of scope

- Per-page robots directives (#2689) — FR-026 leaves the seam.
- Filter-combination landing pages (#2668, spec 218) — FR-080 leaves the slot.
- Alternates across sales channels (international targeting between separate channel hosts).
- News, video or image-only sitemaps; compressed (`.xml.gz`) files.
- Pinging search engines (the ping endpoints are retired by the major engines).
- Fixing #2680 itself.

## Questions for the owner

Each is decided on the recommendation and the dependent tasks are tagged `[OQ-n]`; an override
changes only those tasks.

- **OQ-1 — Split files per language as well as per type?** Recommendation: **no**. Split by type and
  chunk by count. Hreflang alternates work best when a page's language versions are listed together;
  Search Console already reports per index file, and a per-language split multiplies files without a
  crawling benefit. *Alternative*: `sitemap-products-pl-1.xml` etc., for per-language coverage
  reports.
- **OQ-2 — What does the backend's `GET /api/v1/catalog/sitemap.xml` answer?** Recommendation: **the
  same index** the storefront serves for that channel (minus the storefront-pages file, which only the
  storefront can render). A custom storefront that proxies it as a flat document must add the file
  route (upgrade note, marked Breaking for custom storefronts). *Alternative*: keep it as a flat
  document of the first 50 000 URLs — a second, capped implementation, which is what this feature
  removes.
- **OQ-3 — With the SEO module off, is there any sitemap?** Recommendation: **no** — the addresses
  answer "not found" and `robots.txt` names none (Principle XVII: the module that owns the sitemap is
  off). Today the storefront's own sitemap survives SEO being off; the module description and upgrade
  note say so. *Alternative*: the storefront keeps a fallback sitemap of its fixed pages only.
- **OQ-4 — Image entries?** Recommendation: **the product's main image only**, on product entries
  (the same image the product page offers to social previews). *Alternatives*: none at all; every
  gallery image (costlier to read at 500 000 products, little added value).
- **OQ-5 — Keep `<changefreq>` and `<priority>`?** Recommendation: **drop both**; the major engines
  ignore them and they are invented values today. *Alternative*: keep the current fixed values.
- **OQ-6 — Which categories are listed?** Recommendation: **members of the channel that the
  storefront serves** (the intersection). It is today's backend rule plus reachability, it never lists
  a page that does not open, and it stays right whichever way #2680 aligns the storefront.
  *Alternative*: every category the storefront serves, as spec 214 OQ-2 lets the storefront do today
  — would list categories the operator removed from the channel.
- **OQ-7 — A channel whose default robots forbids indexing?** Recommendation: **an empty index and no
  `Sitemap:` line**, like a closed channel. *Alternative*: list as normal and let the page directive
  decide — a sitemap of pages that each say "do not index" is contradictory.
- **OQ-8 — Which blog pages?** Recommendation: **the blog index, every blog category and every
  published post** (today only the latest posts are listed); **not** tag pages or `?page=N` listing
  pages. *Alternative*: include tag pages.
