# Feature Specification: Per-page robots and canonical overrides for products, categories and CMS pages

**Feature Branch**: `feat/220-page-robots-canonical`
**Created**: 2026-12-22
**Status**: Ready for implementation — revised 2026-12-22 after the product-owner review (§ *Applied
after review*) and ruled the same day: every open question is closed (§ *Open questions*, each with
its **Ruling**). OQ-2, OQ-3, OQ-4, OQ-7 and OQ-8 were ruled as recommended; OQ-1 as recommended with
one refinement (a path that is a product, category or CMS page address is checked as that page);
OQ-5, OQ-6 and OQ-9 were already answered by earlier specs and are stated as constraints C-1 – C-3.
**Input**: GitHub issue #2689 ("seo: per-page robots (noindex/nofollow) and canonical overrides for
products, categories and CMS pages"), raised by `specs/216-seo-metadata-import-export/` ruling OQ-3.
Related: `specs/213-url-redirects/` (the target guard and the redirect filter),
`specs/214-category-url-keys/` (category addresses per channel × language; on
`integration/214-category-url-keys`), `specs/216-seo-metadata-import-export/` (the SEO sheet and the
products file's `seo:*` columns), `specs/217-sitemap-index/` (FR-026 and FR-028: the per-page
indexability step of the central sitemap pipeline), `specs/218-filter-landing-pages/` (FR-070 –
FR-075, SC-008: the listing robots policy; FR-019, FR-023: landing pages), `specs/221-numbered-pagination/`
(reserved for issue #2698, in progress: numbered listing pages), `specs/167-storefront-locale-path/` (language
prefixes and `x-default`), issue #2680 (decision of 2026-12-22: the storefront follows the channel's
category assignments).

## Context

After a platform migration a catalogue often carries thin or duplicate category pages and
near-duplicate product pages: a category kept only for navigation, two products that differ by a
pack size, a CMS page copied for a campaign. Today an operator can only change a page's title,
description and sharing card (`packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts`).
Whether a page may be indexed is a sales-channel-wide setting (`seo.default_robots`), and every page's
canonical is its own address. Keeping one page out of the index, or declaring it a duplicate of
another, needs a template change.

This feature adds two values to the SEO overrides an operator already edits, at the scopes those
overrides already have: a **robots directive** (keep this page out of search results, do not follow
its links) and a **canonical override** (this page is a duplicate of that page). It also states,
once, how these values meet every other rule that already decides a page's robots, canonical and
language alternates, so that a page never says "do not index me" and "index that page instead" at
the same time.

## Terms

- **Page** — a product page, a category page or a CMS page in one language on one sales channel.
  The home page `/` is **not** a page in this sense, whether or not a CMS page is chosen as home
  (setting `homepage_cms_page_slug`, `packages/modules/settings/src/backend/services/homepage-resolver.ts`);
  nor are filter landing pages (`specs/218-filter-landing-pages/`), blog pages, search and the
  catalogue listing.
- **Directive override** — the robots directive and the canonical override stored for a page, beside
  its title and description overrides, at the same scopes: a product at Global, Channel or Channel ×
  language; a category or CMS page at a language (all channels).
- **Robots directive** — one of *Index, follow*, *Noindex, follow*, *Index, nofollow*,
  *Noindex, nofollow*, or *inherit* (no value at this scope).
- **Canonical override** — *inherit*, *this page* (cancels an inherited override), another page by
  identity (a product, category or CMS page), or a storefront path **as written, language prefix
  included** (`/en/c/drills`; an unprefixed path is the channel's default language). A path is stored
  as written and never rewritten; wherever it is evaluated — a channel and a language — it is first
  looked up among that channel's product, category and CMS page addresses in that language.
- **Path that is a page address** — a path override that, on the request's channel and in its
  language, is the current address of a product, category or CMS page. It is checked as an override
  to that page by identity (the target conditions below all apply) and shown as such. A path that is
  not one — a landing page, a blog page, an address no page holds yet — is *unverified*. The same
  stored path may be a page address on one channel and unverified on another, or become one later.
- **Page-level noindex** — a page in a language carries `noindex` because of something about the page
  itself: its robots directive, the listing robots policy of `specs/218-filter-landing-pages/`, a
  route's own declaration (search), or an empty landing page. The sales channel's *Default robots* is
  not page-level; it is the channel layer.
- **Active canonical override** — a canonical override to another page whose target, in the page's
  language on the request's channel, is reachable by an anonymous visitor, carries no `noindex`
  directive of its own, carries no canonical override of its own (other than *this page*), is not the
  page itself, and is not the source of a public URL redirect rule. A path target is active only for
  pages in the language its prefix denotes on the request's channel; a path that is a page address
  meets every condition as that page, a former URL key of one counts as a redirect, and of any other
  path only the last two conditions can be checked (it is active but *unverified*). Whether a target
  carries a canonical override is read from what is **stored** for it, never from whether that
  override is active: no second hop is ever evaluated.
- **Excluded language version** — a language in which the page's **own robots directive** says
  `noindex` or its canonical override is active — those two values only (the listing policy, search
  and empty landing pages are states of a request, not of a language version). It is not a language
  alternate of the page's other languages and is not listed in the sitemap.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Keep a thin page out of search results (Priority: P1)

After a migration, an operator finds forty categories that only group two or three products each.
They set the robots directive of each to *Noindex, follow*. Search engines stop indexing them but
still follow their links to the products; the categories leave the sitemap; the categories' other
languages stop naming them as language alternates.

**Why this priority**: it is the issue's first half and the most common clean-up after a migration.

**Independent Test**: set *Noindex, follow* on one category in Polish only; read the category's head
in Polish and English and the channel's sitemap.

**Acceptance Scenarios**:

1. **Given** a category with *Noindex, follow* in Polish, **When** its Polish page is opened, **Then**
   the head carries `noindex, follow`, **no canonical link and no language alternates**, and the page
   still answers `200` with its products.
2. **Given** the same category, **When** its English page is opened, **Then** it carries its own
   canonical and alternates as before, **except** that the Polish address is not among the alternates;
   when Polish is the channel's default language, `x-default` is omitted too.
3. **Given** the same category, **When** the sitemap is rebuilt within its freshness bound, **Then**
   the Polish address is not listed and the English entry names no Polish alternate.
4. **Given** a product with *Noindex, nofollow* at Global and *Index, follow* at *Retail* × English,
   **When** the product is opened on *Retail* in English, **Then** it carries no page-level robots
   directive and keeps its canonical; in every other channel language it carries `noindex, nofollow`.
5. **Given** a page with *Index, nofollow*, **When** it is opened, **Then** it carries `nofollow`,
   keeps its canonical and alternates, and stays listed in the sitemap.
6. **Given** a sales channel whose *Default robots* is *Index, follow* and a page with
   *Index, follow*, **Then** nothing about the page changes: an explicit *Index, follow* only cancels
   an inherited page-level directive.

---

### User Story 2 — Declare a near-duplicate page (Priority: P1)

Two products differ only by pack size. The operator sets the canonical override of the 5-pack to
the 1-pack product. The 5-pack page stays reachable and sellable; its head names the 1-pack's address
in the same language as canonical; it leaves the sitemap and is no longer a language alternate.

**Why this priority**: it is the issue's second half.

**Independent Test**: set a canonical override from product A to product B at Global; open A in two
languages; change B's address; open A again.

**Acceptance Scenarios**:

1. **Given** A with a canonical override to product B, **When** A is opened in English, **Then** its
   canonical is B's English address on the same storefront, and A carries **no language alternates**.
2. **Given** B's English URL key changes, **When** A is opened again after the change reaches the
   storefront, **Then** A's canonical is B's new address — A's override names B, not B's old address.
3. **Given** B is not available to anonymous visitors in German, **When** A is opened in German,
   **Then** the override is not active there: A carries its own canonical and alternates, and the editor
   shows "target not available in German on *Retail*".
4. **Given** B carries a page-level noindex, or a stored canonical override of its own, or B's address
   is the source of a public URL redirect rule, **When** A is opened, **Then** A's override is not
   active (A is self-canonical) and the editor says why. No chain is followed.
5. **Given** a canonical override written as the path `/en/c/cordless-drills` on a channel where `/en`
   is English, **When** A is opened in English, **Then** the canonical is that path on the request's
   storefront; **When** A is opened in Polish, **Then** the override is not active there ("the path is
   in English") and A is self-canonical in Polish — a path never names another language's key, which
   would be a key redirect (category keys per language, `specs/214-category-url-keys/` FR-007; product
   keys per language, `specs/167-storefront-locale-path/`).
6. **Given** an override whose target is A itself, an absolute address (`https://…` — only paths are
   accepted), a protocol-relative address, a path with a query or fragment, or a technical path (`/api/…`, `/sitemap.xml`), **When** it is
   saved, **Then** it is refused with the reason named.
7. **Given** A has both *Noindex, follow* and a canonical override, **Then** A carries `noindex,
   follow` and no canonical; the editor warns that the canonical has no effect while the page is
   `noindex`.
8. **Given** A's canonical override is the path `/en/p/drill-1-pack`, which on *Retail* is product B's
   current English address, **When** A is opened in English on *Retail*, **Then** the path is checked
   as B — it is active only if B meets every condition of scenario 4 and is available there — and the
   editor shows "resolves to product *Drill 1-pack*" rather than "unverified". **When** B's English key
   later changes, **Then** the stored path is not rewritten: it is now B's former key, which the
   storefront redirects, so the override is reported as redirecting and is not active — an override to
   B by identity would have followed the change (scenario 2), and the editor says so.
9. **Given** the same stored path on a second channel where no page holds it, **When** A is opened
   there, **Then** the override is active and *unverified* on that channel; **When** a page later takes
   that address there, **Then** the path is checked as that page from then on, with no new save.

### User Story 3 — One answer when several rules disagree (Priority: P1)

A category with a canonical override is opened with two filters selected, on a channel whose
*Default robots* is *Noindex, follow*, on page 3 of its listing. The operator, the storefront and the
sitemap must agree on one answer.

**Why this priority**: two of the inputs are already shipping (`seo.default_robots`, spec 218's
listing policy) and two more are in progress (spec 218's landing pages, spec 221's page numbers);
without one rule, each surface would combine them differently.

**Independent Test**: run the decision table of `contracts/page-head-resolution.md` §3 as vectors
against the one resolver, the storefront's category, product and CMS heads, and the sitemap step.

**Acceptance Scenarios**:

1. **Given** any combination of the inputs in that table, **When** a page head is rendered, **Then** it
   carries either a canonical (with its alternates, or with none when the canonical is an override) or
   a page-level `noindex` with neither — never both.
2. **Given** a category with *Noindex, follow*, **When** any of its listing states is opened — a sort,
   a filter, a cursor or a page number — **Then** every state carries `noindex, follow` and no
   canonical.
3. **Given** a category with an active canonical override to category B, **When** any of its states
   below the filter threshold is opened, including page N, **Then** its canonical is B's bare address;
   at or above the threshold the state carries the listing `noindex` and no canonical.
4. **Given** a channel with *Default robots* *Noindex, follow*, **Then** every response still carries
   the channel's directive exactly as today (`specs/144-seo-search-engine-robots/`), and a page-level
   `Index, follow` never loosens it.
5. **Given** `/search` or `/catalog?q=…`, **Then** nothing in this feature changes their answer.

---

### User Story 4 — Edit the directives where SEO is already edited (Priority: P2)

The operator edits a category's or CMS page's directives on the SEO screen beside its title and
description, per language; a product's in the product editor's SEO tab, at the editor's scope, saved
with the product's one Save. Each shows the value in force and where it comes from, and, for a
canonical override, whether it is active on each channel and language and why not.

**Acceptance Scenarios**:

1. **Given** the SEO screen with a category in Polish, **When** the operator picks *Noindex, follow*
   and saves, **Then** one audit entry `seo_meta_override.upsert` records the row before and after.
2. **Given** the product editor at *Retail* × English, **When** the operator picks a canonical target
   with the product picker and saves, **Then** the product's one Save writes it with the product's
   other changes in one audited transaction.
3. **Given** a canonical override that is not active somewhere, **Then** the editor lists each
   channel × language where it is not, with the reason.
4. **Given** an administrator without `catalog:write`, **Then** the product editor shows the directives
   read-only, exactly as the other SEO fields; with `catalog:read` the SEO screen opens read-only too
   (issue #2926): every field is disabled, nothing offers to save or remove, and the sitemap card is
   not shown. A CMS page there also takes `cms.read`, since the screen shows the page's own texts.

---

### User Story 5 — Bulk edit after a migration (Priority: P3)

The operator sets `noindex` on 3 000 thin categories and canonical overrides on 800 products with one
file, through the SEO sheet and the products file of `specs/216-seo-metadata-import-export/`.

**Acceptance Scenarios**:

1. **Given** spec 216 is shipped, **When** an SEO sheet with `robots` and `canonical` columns is
   imported, **Then** each cell is validated as the editor validates it, refusals are reported per row
   in the dry run, and the import is one audited Command that can be undone as a whole.
2. **Given** a products file with `seo:robots` / `seo:canonical` columns, **Then** cells are validated
   the same way and written through the product's SEO write; like every products-file import, it has
   no whole-import undo (216 FR-033).
3. **Given** an export, **Then** both columns are written in the form the import reads back unchanged.

---

### User Story 6 — Switching SEO off (Priority: P2)

**Acceptance Scenarios**:

1. **Given** directive overrides stored and `seo` switched off, **Then** every page head is exactly what
   it would be with no override, nothing is deleted, and switching `seo` on restores every override.
2. **Given** `seo` off, **Then** the product editor's save refuses a change to the directives as it
   refuses any SEO change today (`503 MODULE_DISABLED`).

### Edge Cases

- **Target deleted, deactivated or removed from the channel**: the override stays stored, is not
  active where the target is not reachable, and the editor shows "target missing" or "not available";
  nothing is deleted on another module's behalf.
- **Target in a language the page has but the target lacks**: not active in that language only; other
  languages keep it (US2-3).
- **Override in one language only** (a category or CMS page language row): active in that language;
  that language becomes an excluded version and leaves its siblings' alternates and the sitemap; the
  other languages are untouched.
- **Chains and loops** (A → B → C, A ↔ B): never followed. An override whose target has a canonical
  override of its own stored is not active; for A ↔ B, both pages are therefore self-canonical, and the editor
  says so on both.
- **Self-reference**: refused on save for an identity target; a path that is the page's own address
  on a channel in that language is not active there (`target_self`) — it is not refused on save,
  because the same path may be another page's address on another channel.
- **A URL key changes** (`specs/214-category-url-keys/` for categories, product keys alike): an
  override by identity follows the page; an override by path to the old key is now that page's former
  key, which the storefront redirects, and is not active ("target redirects — point the override at
  the page"), whether or not URL redirects is on. A path that no page held and that a URL redirect rule
  now redirects is not active either; one that nothing redirects stays unverified. The editor
  recommends identity targets for these reasons.
- **A product is duplicated**: the copy gets neither directive. A copied `noindex` would silently hide
  the new page, and a copied canonical would point it at the original's target.
- **The home page** `/`: no directive applies to it (FR-018). A CMS page chosen as home keeps its stored
  directives, which have no effect while it is home — its own address answers a permanent redirect to
  `/` today (`storefront/app/(content)/[...slug]/page.tsx`), and the editor says so; they apply again
  if another page becomes home. As a **target**, the CMS page chosen as home resolves to the home
  address in the page's language (`/`, `/en`), and the home can always be named by path (`/`, `/en`).
- **The page is itself the source of a public redirect rule**: it is redirected and renders no head;
  the sitemap's redirect filter omits it first (spec 217 step 3).
- **A category whose own directive is noindex has landing pages** (spec 218): the landing pages keep
  their own rule (FR-019, FR-023 of spec 218); a category's directive does not reach them.
- **A product whose page is a variant URL** (`?variant=`): the product's directives apply; the
  canonical override replaces the product's own canonical the same way.
- **A language added to a channel**: a category or CMS page override written for that language
  applies from then on; a product override applies by its scope.

## Requirements *(mandatory)*

### Functional Requirements

**Storing and editing**

- **FR-001**: The system MUST store, for each product, category and CMS page, a robots directive and
  a canonical override beside its existing SEO overrides, at the same scopes and with the same
  field-by-field fallback: a product's at Global, Channel and Channel × language (Channel × language →
  Channel → Global); a category's or CMS page's at a language. *Inherit* is the absence of a value at
  a scope.
- **FR-002**: The robots directive MUST be one of *Index, follow*, *Noindex, follow*, *Index, nofollow*,
  *Noindex, nofollow*. A page-level directive MUST only restrict: it MUST never loosen the channel's
  *Default robots*, the listing policy or a route's own declaration (constraint C-2, formerly OQ-6).
- **FR-003**: The canonical override MUST be one of: *this page*; another product, category or CMS page
  by identity; or a storefront path (ruling OQ-1). A path MUST be stored as written, language prefix
  included, and MUST be refused when it does not start with a single `/` (absolute addresses are not
  accepted), is protocol-relative, holds a backslash, a control character, a dot segment, a query or a
  fragment, is longer than 2 048 characters, or is a technical path the redirect rules also refuse as
  a source — the path half of the guard of `specs/213-url-redirects/` FR-019. A path override MUST be
  active only for pages in the language its prefix denotes on the request's channel (an unprefixed
  path: the channel's default language), and MUST NOT be active in any other language
  (`target_language`). Wherever a path override is evaluated (a channel and a language), a path that is
  there the current address of a product, category or CMS page MUST be treated as an override to that
  page by identity, and a path that is there a former URL key of one MUST be treated as redirecting;
  the path MUST NOT be rewritten on save or import.
- **FR-004**: A canonical override naming the page itself by identity, or naming a page that does not
  exist, MUST be refused — in the SEO screen's save and in the product save alike. An editor showing a
  canonical override beside a `noindex` directive in force at the same scope MUST warn that the
  canonical has no effect while the page is `noindex`.
- **FR-005**: Every write MUST run through the Command Bus with one audit entry per request whose
  before and after states carry the directive values with the other SEO fields
  (`specs/conventions/audit-state.md`); a product's directives MUST be written by the product editor's
  one Save, in the same transaction as the product's other changes.
- **FR-006**: The SEO screen (categories and CMS pages, per language) and the product editor's SEO tab
  (products, at the editor's scope) MUST show each directive's value in force and its source, and offer
  *inherit*. No new admin screen, permission or command-palette action is added; the existing
  *Open SEO* action's search terms gain "noindex" and "canonical".
- **FR-007**: For a canonical override, the editor MUST show, per channel × language, whether it is
  active and, where it is not, why: target missing, target not available there, target not indexed,
  target has its own canonical override, target redirects, target is the page itself, or (for a path)
  the path is in another language. A path override that is a page address there MUST be shown with
  the page it resolves to; any other active path override MUST be shown as active and *unverified* (its
  target's reachability and directives cannot be checked).

**One rule for robots, canonical and alternates**

- **FR-010**: The robots directive, canonical link and language alternates of every page and listing
  state MUST be decided by one resolver applying the decision table of
  `contracts/page-head-resolution.md` §3, used by the reference storefront and by the sitemap.
- **FR-011**: A page-level `noindex` from any source MUST win over a canonical override: a response
  carrying it MUST carry **no canonical link and no language alternates** (spec 218 FR-071, SC-008,
  extended to every page-level source).
- **FR-012**: A page with an active canonical override MUST carry the target's address in the page's
  language as its canonical and MUST carry **no language alternates**.
- **FR-013**: A page carrying neither MUST carry its own canonical and its own alternates minus its
  excluded language versions; `x-default` MUST be omitted when the channel's default language is
  excluded (constraint C-1, formerly OQ-5), and alternates MUST be omitted entirely when no language other than `x-default`
  would remain. With no directive override stored anywhere for a page, its head MUST be exactly what it
  is today.
- **FR-014**: The channel's *Default robots* MUST keep applying to every response exactly as it does
  today, on top of the page-level answer; it MUST NOT add or remove a canonical or an alternate
  (ruling OQ-2).
- **FR-015**: A category's directive override MUST apply to every state of its listing — filters, sort,
  page size, view, cursor and page number: a page-level `noindex` makes every state `noindex` with no
  canonical; an active canonical override makes every state that is not `noindex` canonicalise to the
  target's bare address; otherwise the listing's own rules apply (spec 218's threshold, spec 221's
  page-number rule).
- **FR-016**: A canonical override MUST NOT be followed through its target's own override, and an
  override that is not active (per *Terms*) MUST behave as *this page* (ruling OQ-3).
- **FR-017**: Search pages, the catalogue listing and filter landing pages MUST answer exactly as their
  own specifications say; no directive override applies to them (ruling OQ-8).
- **FR-018**: A directive override MUST NOT apply to the home page `/`. A CMS page's directives MUST
  have no effect while it is the page chosen as home (its own address redirects to `/`, and spec 217's
  CMS source does not list it); as a canonical target, that page MUST resolve to the
  home address in the page's language.

**Sitemap**

- **FR-020**: The sitemap MUST NOT list an excluded language version, and MUST NOT name it as an
  alternate or as `x-default` of the page's other entries, through spec 217's per-page indexability
  step (FR-026, FR-028), with no other change to the index, file or serving design.
- **FR-021**: A directive change MUST reach the sitemap within spec 217's entity freshness bound for
  the page written and for every page whose canonical override names it; a change of the target's own
  reachability or address reaches pages that name it within spec 217's reconcile bound.

**Storefront delivery**

- **FR-030**: The storefront MUST receive, for a page on the request's channel in the request's
  language, the effective robots directive, the canonical target's address when the override is
  active, and the page's excluded language versions — from the SEO module, cached per page and dropped
  when a directive of that page or of its target changes; staleness is bounded by the cache window.
- **FR-031**: A storefront that does not ask for the directives, and a backend that does not offer
  them, MUST leave every head as it is today; neither side fails because the other is older.

**Bulk**

- **FR-040**: Once spec 216 is shipped, the SEO sheet MUST gain `robots` and `canonical` columns and the
  products file `seo:robots` and `seo:canonical` scoped columns, validated as the editor validates,
  with spec 216's cell grammar (`INHERIT` removes the value; at a product's Global scope, where spec 174
  refuses `inherit`, the neutral values *Index, follow* and *this page* reset it) (ruling OQ-4). Only the SEO
  sheet's import is undoable as a whole; the products file has no whole-import undo (216 FR-033).

**Off-state and compatibility**

- **FR-050**: With `seo` off, no directive override MUST affect any response, sitemap or file, nothing
  MUST be deleted, and switching `seo` on MUST restore every override (Principle XVII).
- **FR-051**: Every user-facing string (editor labels, choices, statuses, refusals) MUST ship in
  English and Polish; the SEO module documentation page MUST describe the directives, the decision
  table in operator terms, and what a custom storefront adds, in English and Polish.

### Key Entities

- **SEO override** (existing) — gains a robots directive and a canonical override (kind and target).
- **Canonical target** — a product, category or CMS page by identity, or a storefront path kept with its language prefix.
- **Page head decision** — for a page or listing state in one language: robots directive, canonical
  (own, override target, or none) and alternates (own minus excluded, or none). Derived, never stored.

## Success Criteria *(mandatory)*

- **SC-001**: For every combination in the decision table (`contracts/page-head-resolution.md` §3),
  the resolver, the storefront's product, category and CMS heads, and the sitemap step give the
  answer the table prescribes — 100 % of vectors, and 0 responses carry a page-level `noindex` beside a
  canonical or alternates.
- **SC-002**: Over a fixture of 200 pages across 2 channels × 2 languages with no directive override,
  every head and every sitemap entry is byte-identical before and after the feature.
- **SC-003**: Over a fixture with overrides in one language only, 100 % of excluded language versions
  are absent from the sitemap and from every sibling's alternates, and no `x-default` points at one.
- **SC-004**: After a target's URL key change, 100 % of identity overrides name the new address within
  the storefront cache window.
- **SC-005**: A head render of a page with an active canonical override adds no more than 15 ms at p95
  to the same render without one (cached): the p95 of the paired differences, with the storefront's
  Data Cache warm. The backend's cost on a cache miss is reported, not limited.
- **SC-006**: With `seo` off, the answers to a fixed list of 100 addresses equal those of an instance
  with no override stored; switching it on restores them with no data loss.

## Assumptions

- This feature is built on top of `specs/217-sitemap-index/`, which already carries
  `specs/214-category-url-keys/` (category addresses per channel × language), and reaches `master`
  after spec 217: its central sitemap pipeline and indexability step, its sources and their
  `seoEntityType` member, and 214's category keys are all present when this feature ships.
- Spec 218's listing policy and spec 221's page-number rule are inputs to the same resolver; whichever
  lands second wires its input.
- Sales-channel content scoping (Principle XII): every target is resolved on the request's channel.

## Out of scope

- Per-page directives on filter landing pages (they have their own SEO fields; OQ-8), blog pages,
  search and the catalogue listing.
- The home page `/` (FR-018).
- `noarchive`, `nosnippet`, `max-image-preview` and other directives.
- Cross-channel or cross-language canonicals (a target is always resolved on the request's channel in
  the page's language).
- An `X-Robots-Tag` header per page (the page-level directive is a `<meta name="robots">`).

## Constraints already ruled elsewhere (closed questions)

These were open questions in the first draft; earlier specs already answer them, so they are stated as
constraints. Their numbers are kept so citations stay stable.

- **C-1 (formerly OQ-5) — `x-default` goes with the default language version.** `x-default` names the
  unprefixed default-language address and exists only where the channel's default language is among
  the page's served languages (`specs/218-filter-landing-pages/` FR-012; `specs/217-sitemap-index/`
  `contracts/sitemap-sources.md` § `SitemapEntity.xDefaultPath`: "`x-default` path exactly where the
  page head declares one"; `specs/167-storefront-locale-path/` url-shape §8). An excluded default
  language therefore removes `x-default` (FR-013, FR-020).
- **C-2 (formerly OQ-6) — page-level directives only restrict.** A document's robots is the
  restriction-by-restriction combination of the page's own declaration and *Default robots*, and
  *Default robots* never makes a page indexable (`specs/144-seo-search-engine-robots/` FR-012, FR-013,
  assumption A3). A page-level *Index, follow* therefore cannot loosen it (FR-002).
- **C-3 (formerly OQ-9) — a product's directives are saved with the product.** A product's SEO is edited
  in the product editor (`specs/174-product-editor-scope-switcher/` FR-094), and the SEO tab stays in
  the host's atomic write (`specs/180-one-save-zone-editors/` FR-023;
  `packages/contracts/src/admin-contributions.save-session.test.ts`); the generic SEO route refuses
  product writes (`refuseProductWrite`, `packages/modules/seo/src/backend/routes.ts`). Directives
  follow the same path (FR-005).

## Open questions

All ruled on 2026-12-22 (technical questions by the coordinator, business questions by the owner);
none is open. Tags are kept for traceability.

- **OQ-1 — Canonical target kinds** *(business)*. **Ruling: (a) — a page by identity and a storefront
  path kept in the language it was written in — with one refinement: a path that is a product,
  category or CMS page address is checked as that page, so only paths to other pages stay
  unverified.** Identity survives URL-key changes (214), applies in every language, and can be
  verified; a path is the explicit same-site URL the issue asks for, is what a file import naturally
  carries, and is the only way to name a page that is not a product, category or CMS page (a landing
  page, a blog post). **Checked, not stored**: the path is stored as written and looked up each time it
  is evaluated, on the request's channel and in its language (FR-003, FR-007; *Path that is a page
  address* in *Terms*). Storing the identity at save was rejected because a path names a page only on
  one channel in one language while the row holding it may be Global (a product) or serve every
  channel (a category or CMS language row); because keys change per channel and language (214), so a
  stored identity would silently move the override when the operator wrote an address; because a path
  that names no page when saved (a page created later, an import ahead of its targets) could never
  become one; and because a file import would need a second resolution path. The lookup is answered by
  the address owners through one optional member of spec 217's `SitemapSource`, the contribution `seo`
  already consumes (research R-3a). *Alternatives considered*: (b) identity only; (c) path only;
  rewriting a resolvable path to an identity at save.
- **OQ-2 — Does a channel-wide `noindex` also withdraw canonicals and alternates?** *(technical)*.
  **Ruling: no** (as recommended): the channel layer stays as `specs/144-seo-search-engine-robots/`
  built it, on every response, independent of the page (FR-014). A channel-wide `noindex` withdraws the
  whole channel from search and its sitemap (217 FR-025), so no canonical inside it can mislead.
  *Alternative considered*: every page reads the channel directive and drops canonical and alternates —
  it changes every page of every such channel for no crawler benefit and couples every route to the
  middleware header. Research R-6.
- **OQ-3 — A canonical override whose target is not indexable** *(business)*. **Ruling: not active**
  (as recommended): the page is self-canonical and indexable, and the editor flags it (FR-007,
  FR-016). It never emits a canonical to a page that will not be indexed, never removes a page from
  search on the strength of another page's state, and keeps every page's answer computable from one
  hop. *Alternatives considered*: the page becomes `noindex`; follow the chain to the first indexable
  page. Research R-4.
- **OQ-4 — Import and export** *(business)*. **Ruling: defined here, shipped after spec 216** (as
  recommended; FR-040). The issue's migration case is a bulk case; the columns are small once 216's
  grammar exists, and defining them now keeps 216's sheet from needing a second design pass.
  *Alternative considered*: a follow-up issue.
- **OQ-5** — closed, see C-1.
- **OQ-6** — closed, see C-2.
- **OQ-7 — How the sitemap step knows which override applies to an entry** *(technical)*. **Ruling: an
  optional `seoEntityType` member on spec 217's `SitemapSource`**, set by the catalogue and CMS sources
  (as recommended) — additive and allowed by the interface's tier, explicit, and keeps a contributor
  without directives (landing pages, blog) out of the lookup. The member, and the omission of
  `xDefaultPath` when the default-language entry is dropped (C-1), are added by spec 217's own first
  pull request; this feature consumes them. `specs/217-sitemap-index/research.md` R-6 step 4 is amended
  to point here. *Alternative considered*: look overrides up by entity id alone across types. Research
  R-8.
- **OQ-8 — Filter landing pages** *(business)*. **Ruling: out of scope** (as recommended; FR-017): they
  keep spec 218's automatic rule and their own SEO fields. A landing page exists to be indexed; its
  only `noindex` case is automatic (empty listing), and adding them would add a fourth entity type
  owned by another module to `seo`'s store. Spec 218 already lists it as a follow-up. A path override
  may still name a landing page (it is then unverified).
- **OQ-9** — closed, see C-3.

## Applied after review (2026-12-22)

Product-owner review of the first draft. Blocking: a path canonical keeps its language prefix and is
active only in that language (B1; FR-003, US2-5, R-3, `data-model.md`, `contracts/page-head-resolution.md`
§4); the home page is out of the directives and a CMS page chosen as home has no effect while it is
home (B2; FR-018); undo only for the SEO sheet (B3; FR-040, US5). Corrections: the existing admin
routes' real shapes and product refusal, the upsert's existing row rule, the instrument
`check:release-intent --since` and the closed-set decision (`contracts/directives-api.md`). Gaps: the
product save's refusals and the `noindex` warning (FR-004), tests for SC-002 (sitemap), SC-004 and
SC-006, an honest pull-request split (`plan.md`). OQ-5, OQ-6 and OQ-9 closed as C-1 – C-3. Cuts:
absolute-address input, the separate alternates helper export, the second partial index and the
separate admin status route.

Review of the pull request, the same day: a target is disqualified by a canonical override **stored**
for it, not by an active one (US2-4, *Terms*; the one-hop reading); the rulings above, with OQ-1's
refinement (US2-8, US2-9, FR-003, FR-007); delivery on top of spec 217's integration branch
(`plan.md` § Delivery).
