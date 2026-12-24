# Feature Specification: Category URL keys per sales channel and language

**Feature Branch**: `feat/214-category-url-keys`
**Created**: 2026-12-17
**Status**: Draft — OQ-1 – OQ-4 ruled 2026-12-17; review of `819af306ad` folded in; OQ-5 ruled
2026-12-17 (§ *Rulings*)
**Input**: GitHub issue #2670 ("Category URL keys per sales channel and language"), building approved
by the owner on 2026-12-17. Must agree with `specs/213-url-redirects/` (issue #2666, PR #2676) on how
a category's former address is kept. Related, out of scope: #2667 (sitemap index), #2668
(filter-combination landing pages, spec 218), #2673 (SEO metadata bulk import/export, spec 216).

## Context

A product's storefront address key follows the scope model — Global, Channel, Channel × language —
and the effective key at a sales channel and language is the narrowest one set (the *URL keys and
redirects* page of the catalog module). A category has none of that: it has a name per language
but **one slug** shared by every sales channel and every language, unique only **under its
parent**. So:

1. The English version of a Polish shop serves `/en/c/wiertarki`; a migrated Magento shop, whose
   category `url_key` is per store view, loses its translated category addresses.
2. The storefront finds `/c/<slug>` by walking the tree and taking the first category with that
   slug. Two categories called "akcesoria" under different parents — common in Magento catalogues —
   cannot both be reached: one of them is silently unreachable.
3. A B2B channel and a retail channel cannot give one category different addresses.
4. A changed slug leaves no redirect (#2666 / spec 213 adds automatic redirects; the key model here
   has to fit it).

This feature gives categories the product's key model, makes `/c/<key>` name exactly one category
on a sales channel and language, makes every place that links to a category use the right key, and
carries the keys through the categories file and the category command port — without changing a
single address of an instance that sets no narrower key.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A category has its own address in each language (Priority: P1)

An operator of a shop selling in Polish and English gives the category *Wiertarki* the English key
`drills` on the retail channel. English visitors now browse it at `/en/c/drills`; Polish visitors
keep `/c/wiertarki`. Every link to the category in English — menus, the category tree, breadcrumbs,
tiles, the canonical link and the language alternates, the sitemap — uses `drills`.

**Why this priority**: it is the issue's first consequence and the reason migrated shops lose
search rankings.

**Independent Test**: set a Channel × language key on one category, open the category in both
languages, read the page head and every link to it on the home page, the menu, a product page and
both sitemaps.

**Acceptance Scenarios**:

1. **Given** category *Wiertarki* with Global key `wiertarki` and a Channel × language key `drills`
   for *Retail* × English, **When** an English visitor opens `/en/c/drills` on *Retail*, **Then**
   the category page answers `200`, its canonical is `/en/c/drills`, and its language alternates
   are `/c/wiertarki` (Polish), `/en/c/drills` (English) and `x-default` `/c/wiertarki`.
2. **Given** the same keys, **When** an English visitor requests `/en/c/wiertarki`, **Then** the
   answer is a permanent redirect (308) to `/en/c/drills` — `wiertarki` is still one of the
   category's current keys, just not the effective one in English.
3. **Given** the same keys, **When** a Polish visitor requests `/c/drills`, **Then** the answer is
   a temporary redirect (307) to `/c/wiertarki` — a key of another language of the channel is never
   served under this one, and may belong to another category tomorrow (the product rule).
4. **Given** the same keys, **When** the storefront renders the menu, the category tree, the home
   page tiles, the not-found page suggestions, the breadcrumb of a product in the category, a
   page-builder category list or grid, and the sitemaps in English, **Then** every link to the
   category is `/en/c/drills`.
5. **Given** a channel *B2B* where the category has no key of its own, **When** a visitor opens
   the category there, **Then** it is served at its Global key `/c/wiertarki` in every language of
   *B2B*.

---

### User Story 2 — `/c/<key>` always names exactly one category (Priority: P1)

The operator migrates a catalogue with *Elektronarzędzia › Akcesoria* and *Ogród › Akcesoria*.
The platform does not let two categories share a key where a visitor could meet both, so every
category is reachable at its own address, and the operator is told which category holds a key when
a save is refused.

**Why this priority**: today one of the two categories is silently unreachable — a correctness
defect, not a feature gap.

**Independent Test**: try to give two categories the same Global key, the same Channel key on one
channel, and the same key on two different channels; read the answers; open each category.

**Acceptance Scenarios**:

1. **Given** a category with Global key `akcesoria`, **When** an operator saves another category's
   Global key as `akcesoria` (under any parent), **Then** the save is refused `409` naming the
   category that holds it.
2. **Given** a category with Channel key `akcesoria-ogrod` on *Retail*, **When** another category
   is given `akcesoria-ogrod` as a Channel or Channel × language key on *Retail*, **Then** it is
   refused `409`; **when** it is given that key on *B2B*, **then** it is accepted.
3. **Given** one category with the key `x` in Polish on *Retail*, **When** the operator gives the
   same category the key `x` in English on *Retail* too, **Then** it is accepted: one category may
   use one key text in several languages of a channel.
4. **Given** a product with URL key `akcesoria`, a CMS page with address `/akcesoria` and a blog
   category `akcesoria`, **When** a category is given the key `akcesoria`, **Then** it is accepted:
   categories live under `/c/`, which nothing else uses, so they never meet.
5. **Given** a key that only differs in case or in Unicode composition from a held one, **When** it
   is saved, **Then** it is compared after normalisation (lower case, NFC) and refused like the
   held one; a key that is not lower-case words joined by hyphens, or is longer than 160
   characters, is refused `422`.

---

### User Story 3 — Upgrading changes no address (Priority: P1)

An instance upgrades. Every address at which it served a category keeps leading to that category —
directly, or, for a slug the upgrade had to respell, with one permanent redirect; nothing an
operator, a crawler, a menu or a page-builder link relied on breaks. The one case the upgrade
cannot decide — two categories whose order on the storefront was undefined — is flagged for the
operator.

**Why this priority**: the owner's condition for building this; a broken upgrade costs every
existing shop its category rankings.

**Independent Test**: on a copy of a production database, list every category address the
storefront and both sitemaps emit before the upgrade, upgrade, and list them again.

**Acceptance Scenarios**:

1. **Given** an instance whose category slugs are all distinct, **When** it is upgraded, **Then**
   each slug becomes the category's Global key, no category has a narrower key, and the list of
   category addresses before and after is identical.
2. **Given** an instance where two live categories share a slug under different parents, **When**
   it is upgraded, **Then** the category the storefront served at that address before the upgrade
   keeps it, and the other one receives a new, unique Global key built from its parent's key
   (ruling OQ-1). The renamed category was unreachable before the upgrade — its address showed the
   other category — so no live address changes. Every rename is recorded (category id, old slug,
   new slug, reason) where an operator can read it after the upgrade, and the upgrade note gives the
   read-only query that lists the affected categories before upgrading.
3. **Given** a live category whose slug is outside the key format (`Akcesoria`,
   `akcesoria_ogrod`, `wiertarki.html` — the categories file accepted any slug), **When** the instance
   is upgraded, **Then** its Global key becomes the normalised spelling (`akcesoria`,
   `akcesoria-ogrod`, `wiertarki-html`), de-duplicated against every other category as in scenario 2,
   and its old address answers one permanent redirect to the new one on every channel and in every
   language — whether or not URL redirects or SEO is installed or on, always to the category's current
   address (ruling OQ-5). The change is recorded with the reason, and the old spelling is listed
   read-only in the category editor.
4. **Given** two categories sharing a slug whose order on the storefront could not be determined
   (equal sort order under the deciding parent), **When** the instance is upgraded, **Then** the
   rename is still made deterministically but is flagged as a tie: the category panel says the
   storefront's order was undefined and names the other category, and the upgrade note's
   pre-upgrade query lists such pairs so the operator can set a sort order before upgrading.
5. **Given** the upgrade changed some slugs, **When** the platform starts after it, **Then** search
   results, menus, sitemaps and URL redirects reflect the new slugs without an operator action
   (except a search re-index where search was switched off during the upgrade).
6. **Given** page-builder links, menu items, e-mail links and integrations that name a category by
   its slug, **When** the instance is upgraded, **Then** they keep working: the slug is the Global
   key, and a Global key overridden by a narrower key still answers with one permanent redirect to
   the effective address (User Story 1 scenario 2).
7. **Given** API clients that read `slug` from the category tree, a product's categories or the
   category read port, **When** the instance is upgraded, **Then** `slug` still carries the Global
   key; the effective key arrives in a new field, `urlKey`, beside it, and the consumer builds the
   address from it with `categoryLogicalPath`.

---

### User Story 4 — Editing a category's keys in the admin (Priority: P1)

In the category panel the operator sees the category's URL key (Global) and, on request, a table of
every sales channel and its languages with the effective address in each, where each cell either
says "uses the key above" or holds a key of its own. One save writes them all.

**Why this priority**: without an editor the model is unusable for the operators it is for.

**Independent Test**: open a category, set a Channel key and a Channel × language key, save, read
the effective addresses, then remove the Channel key and save again.

**Acceptance Scenarios**:

1. **Given** a category, **When** the operator opens it, **Then** the panel shows the Global key
   and a collapsed "Different address per sales channel or language" section that lists, when
   opened, every sales channel, its Channel key, each of its languages' key and the effective
   address (path with the language prefix) at each.
2. **Given** the operator types a key into a channel or language cell and saves, **When** the save
   succeeds, **Then** the effective addresses update, and the change is one audit entry naming
   every key before and after.
3. **Given** the operator clears a cell and saves, **When** the save succeeds, **Then** the scope
   inherits again ("uses the Channel key" / "uses the URL key").
4. **Given** a key another category holds, **When** the operator saves, **Then** the panel shows,
   under the cell, which category holds it and at which channel and language, and nothing is
   written.
5. **Given** the operator has `catalog:read` but not `catalog:write`, **When** they open the panel,
   **Then** they see the keys and the effective addresses read-only.
6. **Given** the admin in Polish, **When** the operator uses the section, **Then** every label,
   hint and error is in Polish.
7. **Given** URL redirects is on and a rule on *Retail* has the source `/en/c/drills` (any origin),
   **When** the operator saves `drills` as the category's English key on *Retail*, **Then** the save
   stops and asks for explicit confirmation, naming the rule and saying what will happen: an "only
   when not found" rule stops applying because the category page now lives there; an "always" rule
   keeps redirecting, so the category will not be reachable at that address. Confirming saves; a
   rule that already targets this same category does not ask (ruling OQ-4a).
8. **Given** URL redirects is off or not installed, **When** the same key is saved, **Then** no
   question is asked (ruling OQ-4a).
9. **Given** a category renamed by the upgrade, **When** the operator opens it, **Then** the panel
   says which key it had before the upgrade and that the upgrade changed it (ruling OQ-1).

---

### User Story 5 — Keys in the categories file and the category command port (Priority: P2)

An integrator migrating from Magento exports the store-view `url_key` of every category into the
categories file as `urlKey@<channel>/<language>` columns and imports it. A key another category
holds is not written and is reported for that row; the rest of the file applies. A connector does
the same through the category command port.

**Why this priority**: migrations are the main source of per-language keys; typing them in is not
realistic for thousands of categories.

**Independent Test**: export the categories file, add `urlKey@retail/en` and `urlKey@b2b` columns,
import, read the report, export again and compare.

**Acceptance Scenarios**:

1. **Given** the categories file, **When** it is exported, **Then** it carries one
   `urlKey@<channel code>` column per sales channel and one `urlKey@<channel code>/<language>`
   column per channel language, each cell the category's own key at that scope or empty when it
   inherits.
2. **Given** a file with a `urlKey@retail/en` column, **When** it is imported, **Then** each
   non-empty cell becomes that category's key at that scope, `INHERIT` removes it, and an empty
   cell changes nothing.
3. **Given** a cell naming a key another category holds at that scope, **When** the file is
   imported, **Then** that key is not written, the row's report names the key, the scope and the
   holding category, and the other cells and rows apply — an integration never takes a key from
   another category.
4. **Given** a header naming an unknown channel code or a language the channel does not offer,
   **When** the file is imported, **Then** the file is refused with that header named, and nothing
   is written.
5. **Given** a connector calling the category command port's key write with three scopes, one of
   them taken, **When** it returns, **Then** two keys are written, the third is reported
   `written: false` with its holder, and one audit entry records the write.
6. **Given** a file whose rows carry `id` and a changed `slug`, **When** it is imported, **Then**
   the row's category gets that slug as its new Global key (ruling OQ-3).
7. **Given** a file with a `urlKey` column instead of `slug`, **When** it is imported, **Then** it
   behaves exactly as `slug`; **given** a file with both columns, **then** the whole file is refused
   and nothing is written (ruling OQ-3).
8. **Given** an exported categories file, **When** it is imported unchanged, **Then** every row is
   matched by its `id` and nothing changes; the export always writes `id` (ruling OQ-3).
9. **Given** URL redirects is on and a cell's key equals the source of an existing rule on that
   channel, **When** the file is imported, **Then** the key is written and the row's report carries
   a warning naming the rule — an import never stops for it (ruling OQ-4a). The command port's key
   write reports the same warning in its outcome.

---

### User Story 6 — A changed key keeps the old address alive (Priority: P2)

An editor changes the English key of *Wiertarki* from `drills` to `power-drills`. The old English
address answers a permanent redirect straight to the new one — through the URL redirects module
(spec 213), exactly as a slug change does there.

**Why this priority**: the issue requires it; spec 213 already designs the mechanism — it observes
each category's addresses — and the key model only has to report every address correctly and
announce every key change.

**Independent Test**: with the URL redirects module on, change a Global key, a Channel key and a
Channel × language key; request every former address in every language of every channel.

**Acceptance Scenarios**:

1. **Given** URL redirects is on, **When** a category's effective key at *Retail* × English changes
   from `drills` to `power-drills`, **Then** within spec 213's bound `/en/c/drills` on *Retail*
   answers a permanent redirect to `/en/c/power-drills`, and no other channel or language gains a
   rule.
2. **Given** a Global key change from `wiertarki` to `wiertarki-akumulatorowe` on a category with
   no narrower keys, **When** it is saved, **Then** the former address redirects in every language
   of every sales channel where it was the effective key, and nowhere else.
3. **Given** keys changed twice (`a → b → c`), **When** `/c/a` or `/c/b` is requested, **Then** each
   answers one redirect to `/c/c` (spec 213: the rule targets the category, not a path).
4. **Given** a former key is later given to another category, **When** it is requested, **Then**
   the other category is served (a former key does not reserve the key; spec 213 automatic rules
   apply only when nothing lives at the address).
5. **Given** URL redirects is switched off while a key changes, **When** the former address is
   requested, **Then** it answers "not found" — unless it is still one of the category's current
   keys, which answers User Story 1's redirects whatever the module state; and switching URL
   redirects back on creates no rule for that change (spec 213 Story 4 scenario 6).

### Edge Cases

- **A category moved under another parent** keeps its keys and its address: keys are flat, not
  paths. Its addresses do not change, so URL redirects observes no move.
- **A deleted category** releases its Global, Channel and Channel × language keys at once, as a
  deleted category releases its slug today; its former addresses answer "not found" and spec 213
  removes its automatic rules.
- **A deactivated category, or one under a deactivated ancestor**, keeps its keys (they stay
  reserved) and answers "not found" at all of them, as today.
- **A sales channel deleted**: its Channel and Channel × language keys go with it. **A language
  removed from a channel**: its Channel × language keys stay, still reserve their key text, do
  nothing, and are shown as "No longer applies" in the panel, where they can be removed.
- **A new sales channel**: every category is served there at its Global key until a narrower key
  is set.
- **A category not bound to a channel** in `sales_channel_categories` is still served on that
  channel's storefront today; this feature keeps that (ruling OQ-2; alignment is issue #2680) and lets keys be set for every
  channel.
- **A key equal to a reserved storefront word** (`cart`, `checkout`, …) is allowed: it is never a
  first path segment, always under `/c/`.
- **An address with more than one segment under `/c/`** (`/c/a/b`) is not a category address; it
  stays "not found" and is left to #2668 (landing pages).
- **An address spelled differently from the key only in letter case** (`/c/Drills` for `drills`)
  answers one permanent redirect to the canonical spelling; it is never served as a second address.
- **A Channel × language key of a language the channel no longer offers** never answers — neither
  served nor redirected to.
- **Language codes** compare case-insensitively (`en-US` = `en-us`) and are stored in the channel's
  spelling, as for products.
- **The same text in two scopes of one category** (Global `x`, Channel `x`) is allowed and
  pointless; the panel notes that the Channel key equals the key it would inherit.

## Requirements *(mandatory)*

### Functional Requirements

**Key model**

- **FR-001**: A category MUST have a **Global key** (required — today's slug), and MAY have, per
  sales channel, a **Channel key** and, per sales channel and language of that channel, a
  **Channel × language key**. There is no language-only key.
- **FR-002**: The **effective key** of a category at a sales channel and language MUST be its
  Channel × language key there, else its Channel key, else its Global key.
- **FR-003**: A key MUST be lower-case words of `a–z` and `0–9` joined by single hyphens, 1–160
  characters, compared after NFC normalisation and lower-casing.
- **FR-004**: A key text MUST name at most one live category: among Global keys everywhere, and
  among Channel and Channel × language keys per sales channel, with no Channel or Channel ×
  language key equal to another category's Global key. One category MAY use one text at several of
  its own scopes.
- **FR-005**: Deleting a category MUST release all its keys; deactivating it MUST NOT.
- **FR-006**: Category keys MUST NOT be checked against product keys, CMS page addresses or blog
  keys (separate address spaces).

**Resolution**

- **FR-007**: The storefront MUST resolve `/c/<key>` at the request's sales channel and language
  to: the category whose effective key it is there (served); else a category whose current key it
  is at another scope of the same channel and language (permanent redirect to its effective
  address); else a category whose effective key it is in another language of the same channel
  (temporary redirect to its address in the request language); else "not found". A request whose
  sales channel does not resolve is answered `400 UNKNOWN_SALES_CHANNEL` by the platform before
  resolution runs.
- **FR-008**: A category MUST be resolvable only while it is live, active and every ancestor is
  active — the visibility the storefront category tree applies today. An unreachable category's
  keys MUST answer exactly like a key of no category.
- **FR-009**: The redirects of FR-007 MUST work whatever the state of the `seo` and `url_redirects`
  modules: they serve a category's **current** keys, not former ones.
- **FR-010**: Resolution MUST be one indexed lookup per key and channel (one more for an address
  outside the key format), with no walk of the
  category tree (SC-003).

**Emitters**

- **FR-011**: Every category address the platform emits MUST use the effective key at the
  channel and language it is emitted for, under that language's path prefix: the category page's
  canonical and `hreflang` alternates (one per channel language, plus `x-default` = the unprefixed
  address on the channel's default language key), breadcrumbs, the storefront category tree, the
  menu (megamenu) and its cache, home-page and not-found tiles, product-page breadcrumbs,
  page-builder category lists and grids, the backend sitemap (one URL per channel language) and the
  storefront sitemap.
- **FR-012**: Category reads that carry `slug` today (the storefront category tree, a product's
  categories, the category read port, the categories file) MUST keep `slug` = the Global key, and
  the storefront reads MUST add the effective key (`urlKey`). No path travels on the wire: a
  consumer builds a category's address from `urlKey` with `categoryLogicalPath` from
  `@endora-commerce/contracts` (owner ruling, 2026-12-18).
- **FR-013**: Links that store a category by slug (page-builder links and buttons, e-mail links)
  MUST keep working: they emit the Global key, which resolves per FR-007.
- **FR-014**: Product filters that take a category slug (`filter[category]`, search) MUST keep
  taking the Global key.

**Writes, audit, events**

- **FR-015**: Every write of a category key — the admin create and update, the category command
  port, the categories file — MUST go through one writer that locks the keys it touches, checks
  FR-004 under the locks, and writes; nothing else writes category keys.
- **FR-016**: An operator's write of a taken key MUST be refused `409` naming, per conflict, the
  key, the channel and language, and the holding category; an integration's write (file, port)
  MUST skip the taken key and report it, writing the rest; no write ever takes a key from another
  category.
- **FR-017**: Every key write MUST be part of an audited Command recording every key before and
  after; a write that changes nothing MUST record nothing.
- **FR-018**: A key write MUST announce the change so the storefront category cache, the menu
  cache and the sitemaps refresh within their existing bounds.
- **FR-019**: Every key change MUST be announced on an event spec 213's category address source
  lists among its change events (`category.url_keys.updated.v1`; `category.updated.v1` for a Global
  key change), and catalog MUST report to that source, per channel and language, every live category
  address — the effective one, and the other current keys as live — so spec 213 can observe every
  move and never fire an automatic rule on an address this feature serves or redirects.

**Admin**

- **FR-020**: The category panel MUST show the Global key and a section listing every sales
  channel, its Channel key, each channel language's key, the source of each effective key and the
  effective address; edits MUST be saved with the rest of the panel in one save.
- **FR-021**: A refusal MUST be shown at the cell it concerns, naming the holder.
- **FR-022**: Reading keys MUST need `catalog:read` and writing them `catalog:write`; no new
  permission, no new screen (the category tree is already in the command palette).
- **FR-023**: Every new string MUST ship in English and Polish.

**Import/export and port**

- **FR-024**: The categories file MUST export and import `urlKey@<channel code>` and
  `urlKey@<channel code>/<language>` columns with the product file's grammar and cell tokens, and
  MUST keep `slug` as the Global key column; `urlKey` MUST be accepted as its alias, and a file
  holding both MUST be refused as a whole; a row with an `id` MUST be matched by id, and the export
  MUST write `id` (ruling OQ-3).
- **FR-025**: The category command port MUST offer a key write returning a per-key outcome, in
  integration mode (FR-016).

**Upgrade**

- **FR-026**: The upgrade MUST turn every live category's slug into its Global key and MUST NOT
  break any address at which the storefront served a category before the upgrade: the address
  either still shows that category or answers one permanent redirect to it (FR-030); a tie of
  FR-029 is flagged instead (US3).
- **FR-027**: Live categories sharing a slug MUST be made unique by the upgrade, keeping the slug
  on the category the storefront served at that address, and renaming the others
  deterministically (ruling OQ-1).
- **FR-028**: Every rename made by the upgrade MUST be recorded durably (category id, old slug, new
  slug, when), readable by an operator after the upgrade in the admin and by a read-only query
  (ruling OQ-1).
- **FR-029**: Every live slug outside the key format MUST be given the normalised spelling by the
  upgrade, de-duplicated against all other categories under the rule of FR-027 (which therefore
  also compares spellings that differ only in case or punctuation); a decision the storefront's
  previous order did not determine MUST be flagged as a tie in the record and shown to the operator.
- **FR-030**: An address the upgrade respelled MUST keep answering one permanent redirect to its
  category's effective address at the request's channel and language, on every channel and
  language, independent of URL redirects and SEO, for as long as the category is reachable and the
  operator has not switched it off (ruling OQ-5). It MUST match the exact stored spelling; it MUST
  never appear in a sitemap, an hreflang alternate or a canonical; the category editor MUST list it
  read-only as "Former spellings (upgrade)". If switching one off is offered (an addition beyond
  the ruling, pending confirmation), it MUST be an audited, undoable Command.
- **FR-031**: After the upgrade, every category it changed MUST be announced once, so search,
  menus, sitemaps and URL redirects reflect the change without an operator action.

**Interplay with URL redirects**

- **FR-032**: When a key write would make a category live at an address that is the source of an
  existing URL redirects rule on that channel (and language, or a rule for all channels or all
  languages), the admin MUST require explicit confirmation naming the rule and its effect, and the
  categories file and the command port MUST write the key and report a warning. A rule that already
  targets the same category is not reported. With URL redirects off or absent, nothing is checked
  and nothing is reported; catalog MUST NOT depend on URL redirects to save a key (ruling OQ-4a).
  *Review of PR #2834 (T063–T067):* the command port's part is `catalogCategoryCommandPort.setUrlKeys`,
  whose outcomes carry the warnings. The port's `create` and `update` do not check, because they
  return nothing that could carry a warning. In the categories file a rule that targets the row's own
  category is reported too: the file asks once per channel for all its rows, and the port leaves out
  one target per call.
- **FR-033**: The implementation MUST NOT reach a release before spec 213's automatic redirects
  (ruling OQ-4b).

**Documentation**

- **FR-034**: The catalog module's pages MUST describe category keys, resolution, the admin
  section, the file columns and the port in English and Polish; the upgrade note MUST describe the
  data change, the stricter uniqueness, the new response fields and what a custom storefront has
  to change.

### Key Entities

- **Category URL key** — a category's key at one sales channel (Channel key) or one sales channel
  and language (Channel × language key). The Global key stays on the category.
- **Effective category key** — derived per (category, channel, language); not stored.
- **Category address (for spec 213)** — a category's effective path at one channel and language,
  reported to spec 213's address source; spec 213 records it and turns a change into a redirect.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On an instance that sets no narrower key, every category URL in the storefront tree,
  the menu, both sitemaps and every page head shows the same category before and after the upgrade
  (fixture: 2 000 categories, 3 channels, 3 languages, including two pairs of duplicate slugs with
  distinct sort orders, and three slugs outside the key format). The only URLs that differ are
  (a) renamed duplicates' new ones — their links before the upgrade led to another category — and
  (b) respelled slugs' new ones, whose old URLs answer one 308 to them. Duplicates flagged as a tie
  are excluded from this criterion and listed instead (100 % of tie-decided renames are flagged).
- **SC-002**: With narrower keys set, 100 % of category URLs emitted by the surfaces of FR-011 for a
  channel and language use the effective key there (same fixture, keys set on 30 % of categories).
- **SC-003**: Resolving a category key answers in under 20 ms at p95 on the backend with 20 000
  categories × 5 channels × 4 languages of keys, and the storefront category tree response grows by
  no more than 25 % in bytes on that fixture. *(Amended 2026-12-18 from 15 %, measured 21.2 %:
  `urlKey` is required on every node, and it costs about the key's length plus ~12 bytes on a
  ~150-byte node.)*
- **SC-004**: Two concurrent writes giving two categories the same key never both succeed (100
  parallel attempts, zero duplicates).
- **SC-005**: An operator sets a different English key for a category in under one minute from the
  category tree.
- **SC-006**: A categories file of 5 000 rows with 4 key columns imports in under 30 seconds, and
  re-exports cell-identical.
- **SC-007**: With URL redirects on, 100 % of former effective addresses answer one permanent
  redirect to the new address within spec 213's bound (60 seconds on the event path, one 15-minute
  sweep if an event was lost).

## Assumptions

- Categories are served on every sales channel today (the storefront tree does not filter by
  `sales_channel_categories`); keys follow that (ruling OQ-2). Aligning the two is issue #2680.
- A category's audience is not restricted per customer; whether the category page lists any
  products for a buyer is the listing's business, not the key's.
- Keys are flat; the category tree is shown by breadcrumbs, not by the address.
- Existing slugs may be outside the key format: only the admin and the command port ever enforced
  it, the categories file did not.
- Products' former keys stay as they are (`product_url_redirects`, `seo` gate); this feature does
  not touch them.
- The storefront is the reference storefront; a custom storefront adopts the resolve endpoint and
  the new `urlKey` field, building links with `categoryLogicalPath` (upgrade note).

## Out of scope

- Hierarchical category addresses (`/c/parent/child`) — research R-2 says why.
- SEO metadata bulk import/export (#2673, spec 216); filter-combination landing pages (#2668, spec
  218); the sitemap index and `xhtml:link` alternates inside sitemaps (#2667). This feature keeps
  them possible: the `@<channel>/<language>` column grammar is the one 216 will extend, and
  `/c/<key>/…` is left free for 218.
- Former-key reservation for categories (the product shape) — research R-5 says why.
- Aligning category reachability with `sales_channel_categories` membership, including the backend
  sitemap's divergent membership filter — issue #2680 (ruling OQ-2).
- Rewriting stored page-builder and e-mail links to the effective key (they resolve with one hop
  where a narrower key overrides the Global key, as product links do today).

## Rulings

**Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override.** The owner
added that breaking changes belong in now, while adoption is low. The ids are kept for traceability
(`ruling OQ-n` in research.md, plan.md and the contracts; tasks.md § *Ruling traceability*); no task
is blocked.

- **OQ-1 — Duplicate slugs at upgrade: as recommended, and the change stays marked breaking.** The
  category the storefront reached first at that address keeps it; every other one becomes
  `<parent's slug>-<slug>` (cut to 160 characters), then `-2`, `-3` … until free; a root category
  gets `-2`, `-3` …. Additionally: the migration records every rename (category id, old slug, new
  slug) in a catalog table the admin shows on the category and an operator can query (research R-8);
  the upgrade note says a renamed category was unreachable before, so no live address changes, and
  gives the read-only duplicate query.
- **OQ-2 — Keys on every sales channel, no membership check: as recommended.** Aligning category
  visibility with `sales_channel_categories` — including the backend sitemap's divergent membership
  filter — is issue #2680, and is not fixed here.
  *(2026-12-23)* #2680 replaced this ruling for addresses: a channel with category assignments shows only
  the categories assigned to it whose every ancestor is assigned too, so the address of any other
  category is not that category's page there, neither for a visitor, nor for a URL redirect, nor for a
  typed canonical path (spec 220). Keys are still stored for every channel.
- **OQ-3 — Categories file: as recommended.** Rows with an `id` are matched by id; `urlKey` is an
  alias of `slug`; a file holding both is refused as a whole; the export writes `id` (it already
  does — `exportHeader` starts with `id` — and a test now holds it, so the round trip works).
- **OQ-4 — Former keys through URL redirects, no reservation: accepted, with two conditions.**
  - **(a) Shadow warning.** No hard reservation, but the admin key field and the file (and the
    command port) warn when the new key is the source of an existing URL redirects rule on that
    channel — the live category would shadow the rule, as spec 213's `LAZY_RULE_OVER_LIVE_PAGE`
    reasoning says. The admin form asks for explicit confirmation; the file reports a per-row
    warning. Catalog asks through an optional port that is simply absent while URL redirects is off,
    which means no warning (research R-19; Constitution I and XVII).
  - **(b) Release gate.** 214's implementation does not ship in a release before spec 213's automatic
    redirects (213 PR-7; spec 213 reaches `master` as one merge request from
    `integration/213-url-redirects`). plan.md § *Release gate*; enforced by tasks T061–T062.

- **OQ-5 — A catalog-owned permanent redirect for slugs the upgrade respells (review B1).**
  Ruling dated 2026-12-17, made on the owner's behalf; owner informed, no override: **allowed, with conditions** —
  (1) it targets the category's effective key at the request's channel and language, never a stored
  path, so later key changes never create a chain; (2) it matches the exact stored spelling and adds
  no case folding beyond what URL redirects' normalisation does upstream — URL redirects' middleware
  runs first, then the category resolve; (3) the category editor shows the rows read-only as
  "Former spellings (upgrade)" (Polish translation), with no create or edit; switching one off is
  allowed as an audited Command; (4) old spellings never appear in a sitemap, hreflang or canonical;
  (5) it works whether URL redirects or SEO is on or off, and the documentation names it as the one
  category redirect catalog owns; (6) the migration's tie case is tested with its deterministic
  winner. Research R-21; FR-030.
