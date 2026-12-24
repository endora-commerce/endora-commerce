# Feature Specification: URL redirects — migration maps, automatic address moves, a 404 log and a map tester

**Feature Branch**: `feat/213-url-redirects`
**Created**: 2026-12-17
**Status**: Draft
**Input**: GitHub issue #2666 ("URL redirect module"), building approved by the owner on 2026-12-17.
Related, out of scope unless they touch the redirect design: #2667 (sitemap index; the storefront
sitemap caps products at 5 000 and duplicates the backend `seo` sitemap) and #2668 (indexable
filter-combination landing pages, which will need automatic redirects when their address changes).

## Context

A merchant moving to Endora Commerce from another platform (Magento 2, Shopware, PrestaShop,
WooCommerce…) arrives with thousands of old addresses that must answer a permanent redirect to
their new counterpart, in one step. Today the platform:

- keeps a former **product** URL key as a permanent redirect when the key changes (`catalog`,
  at most 50 per product and sales channel, never chained) and does the same for **blog** posts
  and blog categories (`blog`); both are served only while the `seo` module is switched on;
- has nothing for an arbitrary old address → new address, no file import or export of redirects,
  no "gone" answer, no normalisation of case, trailing slash or query string, no redirect when a
  **category** slug or a **CMS page** address changes (the CMS documentation says so in as many
  words: "the old address stops answering; there is no automatic redirect from it"), and no log
  of addresses that answer "not found".

So the migration map lives in nginx or the CDN, outside the platform, its audit log and its admin.

This feature adds a module that owns **redirect rules** — per sales channel and optionally per
language — an import and export of them, automatic redirects when a category or CMS page address
changes, a log of "not found" addresses with a one-click "create a redirect", hit counts for
cleanup, and a tester that runs a list of old addresses against a storefront and reports where
each one ends up.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Old addresses land on their new page in one hop (Priority: P1)

An operator preparing a launch enters (or imports, Story 2) the old shop's addresses and where
each should go now: a product, a category, a CMS page, a blog entry, a storefront path, or — for
addresses that should simply disappear — "gone". After the launch every old address a visitor or
a search engine requests answers one redirect straight to the final page.

**Why this priority**: it is the reason the feature exists; without it the migration map has to
live outside the platform.

**Independent Test**: create one rule per target kind on a sales channel, request each source
address on that channel's storefront, and observe one redirect with the chosen status to the
expected final address, and a "gone" answer for the gone rule.

**Acceptance Scenarios**:

1. **Given** a rule `/old-drill.html` → product *Cordless drill* (301) on channel *Retail*,
   **When** a visitor requests `https://retail.example/old-drill.html`, **Then** the answer is
   `301` to the product's current address on *Retail* in the channel's default language, and the
   next request lands on the product page with `200`.
2. **Given** the product's URL key is later changed, **When** the old address is requested again,
   **Then** it redirects to the **new** key's address directly — never to the previous key.
3. **Given** a rule with status 410 for `/discontinued-range`, **When** it is requested, **Then**
   the storefront answers `410` with a "this page no longer exists" page that search engines are
   told not to index.
4. **Given** the same source on channel *Retail* and on "all channels" with different targets,
   **When** it is requested on *Retail*, **Then** the *Retail* rule wins; on any other channel the
   all-channels rule applies.
5. **Given** a rule with a language (*en*) whose source is `/c/power-tools`, **When** the channel
   serves English under `/en`, **Then** `/en/c/power-tools` is redirected and `/pl/c/power-tools`
   is not; and when the channel's default-language prefix switch is later flipped, the rule still
   matches the English address under its new spelling without a second hop.
6. **Given** a rule is saved, **When** at most one minute has passed, **Then** every storefront
   process of that channel applies it; a deleted or disabled rule stops applying within the same
   bound.
7. **Given** a rule whose target is a product that does not exist on the channel (out of the
   channel, unpublished, archived, outside its window), **When** its source is requested, **Then**
   the answer is the storefront's ordinary "not found".
8. **Given** a rule whose target is a product restricted to an audience (not visible to anonymous
   visitors), **When** a signed-in buyer who may see the product requests the source and no page
   lives there, **Then** they get the redirect to the product; **when** an anonymous visitor or a
   buyer who may not see it requests it, **then** the answer is the same "not found" as for a
   source with no rule — and nothing the storefront downloads without a session reveals the rule,
   its source or the product's address (Ruling OQ-6 as amended on 2026-12-17).
9. **Given** a sales channel closed to anonymous visitors, **When** an anonymous visitor requests a
   rule's source, **Then** they are sent to the sign-in page and, after signing in, back to the old
   address, which then redirects them to its target — so a B2B migration keeps working.

---

### User Story 2 — Import, export and dry-run a migration map (Priority: P1)

The operator exports the old shop's URL list into a spreadsheet, fills in the targets, and imports
it through the import/export centre. A dry run first reports, row by row, what would be created or
updated and what is refused or suspicious: an address that is already a live page, loops, chains,
duplicates, unknown products, and targets that would send visitors to another site.

**Why this priority**: tens of thousands of rules cannot be typed in; the dry run is what makes a
migration safe to apply.

**Independent Test**: import a file of 50 000 rows in dry-run mode, read the report, fix the
refused rows, apply, export, and compare the export with the file.

**Acceptance Scenarios**:

1. **Given** a file with 50 000 valid rows, **When** it is dry-run, **Then** the report lists
   created/updated/unchanged counts and nothing is written; **when** it is applied, **then** all
   rows are in force on the storefront within the bound of Story 1 scenario 6.
2. **Given** rows `A → B` and `B → C`, **When** the file is dry-run, **Then** both are reported as
   a **chain** and the report offers to point `A` straight at `C`; applying with that option writes
   `A → C` and `B → C`.
3. **Given** rows `A → B` and `B → A` (or a row whose target is its own source), **When** the file
   is dry-run, **Then** the rows are refused as a **loop** and nothing of the loop is written.
4. **Given** a row whose target is `//evil.example/x`, `/\evil.example`, `http://…` or an
   `https://` address on a host that is neither one of the platform's own storefront addresses nor
   on the allowed-hosts list, **When** it is dry-run, **Then** the row is refused as an **off-site
   target**.
5. **Given** a row whose source is the current address of a live product, category, CMS page or
   blog entry, **When** it is dry-run, **Then** it is reported as **shadowing a live page**: with
   "always" it is accepted with that warning; with "only when not found" it is accepted and noted
   as inactive while the page lives.
6. **Given** a row whose source is one of a product's former URL keys, **When** it is dry-run,
   **Then** it is accepted with the warning that it **overrides the product's own redirect**.
7. **Given** a row naming a product by SKU, **When** no live product has that SKU, or the importing
   administrator may not see that product, **Then** the row is refused as an **unknown target** —
   the same answer in both cases.
8. **Given** an applied import, **When** the operator chooses **Undo import**, **Then** every rule
   the import created is removed and every rule it changed is restored, except rules changed since,
   which are listed as conflicts and left as they are.
9. **Given** any set of rules, **When** they are exported, **Then** the file re-imports to the same
   set (round trip, notes beginning with `=`, `+`, `-` or `@` included), and the export also lists,
   marked read-only, the product and blog redirects the platform keeps on its own. Rules whose
   target the exporting administrator may not see are left out of the file and counted.

---

### User Story 3 — Search engines are never told about an address that redirects (Priority: P1)

**Why this priority**: a sitemap that lists a redirecting address is a defect search engines
report, and an "always" rule may cover the address of a live page.

**Independent Test**: create an "always" rule whose source is a live product's address, then read
the backend sitemap and the storefront sitemap of that channel.

**Acceptance Scenarios**:

1. **Given** an "always" rule whose source is a live product's, category's, CMS page's or blog
   entry's address in a language, **When** either sitemap of that channel is generated, **Then**
   that address in that language is absent from it.
2. **Given** the rule is deleted or disabled, **When** the sitemaps are next served, **Then** the
   address is listed again.
3. **Given** the redirect module is switched off, **When** the sitemaps are served, **Then** they
   list exactly what they listed before this feature.
4. **Given** a rule whose target only some signed-in buyers may see, placed over a live page's
   address, **When** either sitemap is generated, **Then** the page is listed in both — it answers
   the page to every visitor — and the rule form warned that the rule cannot hide the page; **and**
   nothing either sitemap or anything the storefront downloads reveals where such a rule sits
   (Ruling R2).

---

### User Story 4 — A category or CMS page keeps its old address alive when it moves (Priority: P2)

An editor renames a category's slug, or a CMS page's slug in a language, or moves a CMS page
under another parent while "include the parent page's path" is on. The old address now answers a
permanent redirect to the new one, in every sales channel and language where it was served.

**Why this priority**: today such a change silently breaks every inbound link; products and blog
entries already behave this way.

**Independent Test**: change a category slug and a CMS page slug; request the former addresses.

**Acceptance Scenarios**:

1. **Given** a category served at `/c/drills` on two channels, **When** its slug becomes
   `power-drills`, **Then** `/c/drills` on both channels (in every language prefix) answers a
   permanent redirect to `/c/power-drills`.
2. **Given** a CMS parent page is renamed while its children include the parent's path, **When**
   the save completes, **Then** every child's former address redirects to its new address.
3. **Given** a slug is changed twice (`a → b → c`), **When** `/a` or `/b` is requested, **Then**
   each redirects straight to `/c`.
4. **Given** a former address is later taken by another live page, **When** it is requested,
   **Then** the live page is served (an automatic redirect never hides a live page).
5. **Given** the entity is deleted, **When** its former addresses are requested, **Then** they
   answer "not found", and the automatic rules are removed.
6. **Given** the redirect module is switched off while a slug changes, **When** it is switched
   back on, **Then** that change produced no redirect (off means absent), and the documentation
   says so.
7. **Given** a slug change whose change notification is lost (a process stops at the wrong moment),
   **When** at most 15 minutes have passed, **Then** the former address redirects anyway.
8. **Given** a slug changed `a → b` and then back `b → a`, **When** `/a` and `/b` are requested,
   **Then** `/a` serves the page, `/b` redirects to it, and no loop exists.
9. **Given** a manual rule whose target is the path `/c/drills`, **When** that category's slug
   becomes `power-drills`, **Then** the manual rule's source redirects to `/c/power-drills` in one
   hop, and the rule list suggests pointing the rule at the category itself.
10. **Given** the CMS module is switched off, **When** the daily cleanup runs, **Then** no automatic
    rule of a CMS page is removed (the pages are unknown, not deleted).

---

### User Story 5 — Patterns, normalisation and "gone" (Priority: P2)

Old platforms produced whole families of addresses: `/catalog/product/view/id/123`,
`/index.php/…`, `/Shop/Drills/`, `?SID=…`. The operator covers a family with a prefix or a pattern
rule, and every spelling variant of an old address — upper case, a trailing slash, a session
parameter — reaches its target in one hop.

**Independent Test**: create a prefix rule and a pattern rule, request variants of their sources
with different case, trailing slashes and query strings, and observe one hop to the expected
target each time.

**Acceptance Scenarios**:

1. **Given** a prefix rule `/blog-old/` → `/blog/` with "keep the rest", **When** `/blog-old/2019/x`
   is requested, **Then** it redirects to `/blog/2019/x`.
2. **Given** a pattern rule `/shop/*/*.html` → `/c/$1`, **When** `/shop/drills/bosch-x.html` is
   requested, **Then** it redirects to `/c/drills`.
3. **Given** an exact rule for `/old-page`, **When** `/OLD-PAGE/`, `/old-page/` or
   `/old-page?utm_source=news` is requested, **Then** each redirects to the target, the last one
   carrying `utm_source=news` over.
4. **Given** a rule whose query handling is "match" for `/index.php?id_product=12`, **When**
   `/index.php?id_product=12&id_lang=1` is requested, **Then** it matches; `/index.php?id_product=13`
   does not.
5. **Given** both an exact rule and a pattern rule match a request, **When** it is requested,
   **Then** the exact rule applies.
6. **Given** a pattern with more wildcards than allowed, or a channel already at its pattern limit,
   **When** it is saved, **Then** it is refused with the limit named.

---

### User Story 6 — Find broken inbound links and fix them (Priority: P2)

After launch the operator opens the **Not found** log: the addresses visitors asked for that
answered "not found", per channel, with how often and when last. One action turns an entry into a
redirect; another dismisses it. Each rule shows its own hit count and last hit, so rules nobody
uses any more can be removed.

**Independent Test**: request a few non-existent addresses on a channel, open the log, promote one
to a rule, and request it again.

**Acceptance Scenarios**:

1. **Given** visitors requested `/old-x` 40 times and `/old-y` twice, **When** the operator opens
   the log for that channel, **Then** both are listed, most frequent first, with first and last
   seen times and no query string.
2. **Given** an entry, **When** the operator chooses **Create redirect**, **Then** a rule form
   opens with the source filled in; saving it removes the entry from the open list.
3. **Given** an address under a storefront area that carries personal or secret parts (account,
   sign-in, return-tracking links), **When** it answers "not found", **Then** it is not logged.
4. **Given** the log is switched off in the settings, **When** addresses answer "not found",
   **Then** nothing is recorded; already recorded entries remain until they expire.
5. **Given** an entry not seen for longer than the retention period (default 90 days), **When**
   the daily cleanup runs, **Then** it is removed.
6. **Given** a rule that matched 120 requests, **When** the rule list is opened, **Then** it shows
   about 120 hits and the time of the last one, and can be sorted and filtered by both.

---

### User Story 7 — Test a migration map against a storefront (Priority: P3)

Before switching DNS the operator uploads the old URL list (optionally with the expected target
per row) and runs it against the staging storefront. The report shows, per row, the first status,
the final address and status, the number of hops, and whether it matches the expectation.

**Independent Test**: run a list of 20 addresses (redirected, chained, looping, not found) against
a storefront the platform knows, and download the report.

**Acceptance Scenarios**:

1. **Given** a list of addresses and the channel's own storefront address (allowed with no setup)
   or a storefront address on the tester's allowed-hosts list, **When** the run completes, **Then** each row
   shows first status, final address, final status, hop count and pass/fail against the expected
   target.
2. **Given** an address that loops, **When** it is tested, **Then** the row is reported as a loop
   after at most 10 hops.
3. **Given** a storefront address on any other host, or one that resolves to a private network
   address without being explicitly allowed, **When** a run is started, **Then** it is refused; and
   **given** an allowed address that redirects to a host off the list, **then** that hop is not
   requested and the row ends as "left the allowed hosts".
4. **Given** the operator only wants to check the rules, not a live storefront, **When** they
   choose **Simulate**, **Then** the list is evaluated against the rules as stored, without any
   network request, and the same report is produced.

---

### User Story 8 — Switching the module off (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the redirect module is switched off, **When** any rule's source is requested, **Then**
   the storefront answers exactly as if the module had never been installed — the page if one
   exists there, else "not found"; no 404 is logged and no hit is counted.
2. **Given** it is off, **When** an administrator looks for it, **Then** there is no sidebar entry,
   no ⌘K action, no "URL redirects" entity in the import/export centre, no settings group, and its
   API answers "module disabled".
3. **Given** it is off, **When** a product URL key or a blog key changes, **Then** the existing
   product and blog redirects keep working exactly as they do today (they depend on the `seo`
   module, not on this one).
4. **Given** it is switched back on, **Then** every rule, log entry and setting is as it was, and
   the storefront applies the rules again within the bound of Story 1 scenario 6.

---

### User Story 9 — Undo a bulk delete (Priority: P2)

An operator selects a few hundred rules in the list and deletes them, then realises the selection
was wrong. They undo the deletion: the rules come back as they were, and any rule that can no longer
come back safely is named with the reason (Owner ruling OD-1).

**Why this priority**: a bulk delete can remove up to 1 000 rules in one click; without an undo, a
wrong selection is repaired by hand from the audit log, while old addresses answer "not found".

**Independent Test**: bulk-delete 300 rules, re-create one of their sources by hand, undo the
deletion, and check that 299 rules are back with their ids, values and hit counts, and the
re-created one is reported as a conflict and left as it is.

**Acceptance Scenarios**:

1. **Given** the operator bulk-deletes rules, **When** the deletion completes, **Then** the rule
   list says how many were deleted and offers **Undo** beside that message until the operator
   leaves the list or starts another bulk action; the deletion is also listed on the *Bulk
   deletions* page for 180 days, with **Undo**.
2. **Given** a bulk deletion of 300 rules, **When** the operator undoes it and nothing has changed
   since, **Then** all 300 rules are back with their ids, values, hit counts and last hits, and the
   storefront applies them again within the bound of Story 1 scenario 6.
3. **Given** a rule with the same source, scope, language and match type as a deleted rule was
   created since, **When** the deletion is undone, **Then** that deleted rule is not restored and is
   listed as a conflict naming the newer rule; the newer rule is unchanged; every other rule is
   restored.
4. **Given** restoring a deleted rule would now form a loop or a chain with the rules in force, or
   would be refused if saved today (protected source, off-site target, missing target, language no
   longer served, channel limit reached), **When** the deletion is undone, **Then** that rule is
   listed as a conflict with the reason and not restored; the rest are restored.
5. **Given** an undo that left conflicts, **When** the operator removes their cause and chooses
   **Undo** again, **Then** only the rules this deletion has never restored are retried — a rule
   restored by an earlier undo and deleted again since stays deleted; an undo that restored
   everything cannot be repeated.
6. **Given** a bulk enable or disable, or the delete of a single rule, **Then** no undo is offered:
   the opposite bulk action reverses an enable or disable, and a single delete is confirmed first.

### Edge Cases

- **Two rules with the same source** at the same scope: refused (`409`), naming the existing rule.
- **A source that is a technical storefront address** (`/api/…`, `/_next/…`, `/robots.txt`,
  `/sitemap.xml`, `/llms.txt`, `/manifest.webmanifest`, the federated sign-in handlers, the outage
  page) or under a storefront area a buyer cannot do without (`/cart`, `/checkout`, `/login`,
  `/account`, …; the built-in list is `PROTECTED_STOREFRONT_SEGMENTS` in `@endora-commerce/contracts`,
  in force whatever the deployment's settings hold) or one the deployment reserves itself
  (`cms.reserved_slug_segments`), with or without a language prefix: refused — such a rule would break
  the shop. A prefix or pattern rule that covers a built-in area from above (`/pl/**`) is saved and
  does not answer there; no automatic rule starts in one. Addresses under the product (`/p/`) and category
  (`/c/`) areas and the blog prefixes are data, not routes, and are allowed.
- **The home page** `/` as a source: refused.
- **A target that is its own source**, after normalisation: refused as a loop.
- **A pattern capture that would produce `//host` or a backslash** at the start of the target:
  the rule is refused on save; a request that would produce one at match time is not redirected.
- **A source with non-ASCII characters** (`/żółw`) or percent-encoding (`/%C5%BC%C3%B3%C5%82w`):
  both spellings are the same source.
- **The target entity is deleted**: manual rules stay and are shown as "target missing" (they do not
  redirect); automatic rules are removed.
- **A channel is deactivated**: its rules stay and do nothing; reactivation restores them.
- **A language is removed from a channel**: its language-scoped rules stay and do nothing on that
  channel; they are shown as "language not served".
- **The storefront cannot reach the backend at start-up**: it serves no redirects until its first
  successful read (bounded wait of two seconds once), then keeps serving the last known rules while
  the backend is unreachable.
- **A closed store** (anonymous access off): an anonymous visitor on a rule's source goes to the
  sign-in page with the old address as the return address; after sign-in the rule applies
  (Story 1 scenario 9). Nothing about the channel's rules — sources included — is in its public data.
- **A rule whose target is visible only to some buyers** is consulted only when no rule visible to
  everyone matches and the address would otherwise be "not found": it can never hide a live page,
  whatever its "applies" setting, and the form warns when it is placed over one.
- **`/gone` requested directly**: "not found", with the module on or off. An existing CMS page whose
  slug is `gone` stops being reachable at `/gone`; the upgrade note says so.
- **A product's former key covered by a manual rule**: the manual rule wins (it is evaluated first);
  the rule list shows the override.
- **An "always" rule over a live page**: the page is no longer reachable at that address; the rule
  form shows the warning before save, and the sitemaps drop the address.
- **More rules than the per-channel limit** (100 000, counting all-channels rules): a save or an
  import beyond it is refused with the limit named.
- **A restricted administrator** (product visibility rules) creating a rule for a product hidden
  from them cannot pick it; an existing rule targeting it shows its address only, never its name.

## Requirements *(mandatory)*

### Functional Requirements

**Rules**

- **FR-001**: The system MUST let an operator create, edit, enable/disable and delete redirect rules.
  A rule has a scope (one sales channel or all channels; optionally one language of that scope), a
  source, a match type (exact, prefix, pattern), a query-string handling, an "applies" mode
  ("always" or "only when not found"), a status (301, 302, 307, 308 or 410), a target (unless 410),
  an optional note, and an origin (manual, import, automatic, from the not-found log).
- **FR-002**: A target MUST be one of: a storefront path; an absolute `https://` address on an
  allowed host (FR-020); or an entity — product, category, CMS page, blog post, blog category, and
  any entity type another module later registers (e.g. landing pages, #2668). An entity target
  MUST always resolve to the entity's **current** address on the request's channel in the rule's
  language (the channel's default language for a rule without one), so rules never chain because
  an entity moved.
- **FR-003**: A rule without a language MUST match the address as the browser sends it. A rule
  with a language MUST match the address within that language regardless of how the channel
  currently spells that language's path prefix, and a path target of such a rule MUST be served
  under that language's prefix.
- **FR-004**: Default status for a new manual or imported rule MUST be 301; automatic rules use 308,
  as the product and blog redirects do.
- **FR-005**: A 410 rule MUST answer `410 Gone` with a page search engines are told not to index.

**Matching, precedence, normalisation**

- **FR-006**: Every redirect whose target anonymous visitors may see MUST be answered by the
  storefront **before** the page is rendered and without a request to the backend per visitor
  request; rule changes MUST be in force on every storefront process within 60 seconds (SC-002). The
  only backend request a redirect may cost is the one of FR-022, made only for a signed-in visitor
  whose address would otherwise be "not found".
- **FR-007**: Precedence MUST be one deterministic total order, so that at most one rule applies to a
  request: rules visible to everyone before visitor-dependent ones (FR-022); channel-specific before
  all-channels; exact (with a query condition first) before pattern before prefix; within a type the
  more specific rule first; a rule on the browser address before a language rule; then the older
  rule, then the rule id. The storefront contract states the order once and the shared test vectors
  encode it.
- **FR-008**: "Only when not found" rules MUST NOT apply while the source is the current address of
  a live entity on that channel and language.
- **FR-009**: Patterns MUST be limited to literal segments, `*` (exactly one path segment, captured)
  and a trailing `**` (the rest of the path, captured), referenced in the target as `$1`…`$9`; at
  most 8 wildcards per pattern and 1 000 prefix-or-pattern rules per channel. No regular expressions.
- **FR-010**: Matching MUST ignore case (per channel setting, default on), a trailing slash
  (except on `/`), repeated slashes and percent-encoding differences of the path. The case,
  trailing-slash (with or without a language prefix), encoding and query variants of a source MUST
  reach the target in one hop. Repeated-slash and backslash variants are first normalised by the
  storefront framework with a hop of its own, so they take two hops; a deployment MAY remove that
  hop by collapsing them at its reverse proxy or CDN, documented as an optional hardening step
  (Ruling R1). A pattern's captured segments MUST keep the spelling the visitor used.
- **FR-011**: Query handling MUST be per rule: **ignore** (default — the request's query is dropped
  except the tracking parameters `utm_*`, `gclid`, `fbclid`, `msclkid`, which are carried over),
  **pass** (all request parameters are carried over; the target's own parameters win on a clash),
  **match** (the rule's source names parameters that must all be present with those values; other
  parameters are ignored and dropped as under ignore).
- **FR-012**: A redirect answer MUST carry the caching headers the storefront uses for its existing
  redirects: a permanent one is cacheable for at most one hour; a temporary one is not stored by a
  shared cache.

**Safety**

- **FR-013**: A source MUST be refused when it is empty, `/`, longer than 2 048 characters, not a
  path, a technical storefront address or under an area the deployment reserves (Edge Cases), when
  it duplicates another rule's source at the same scope, or when it looks like a regular expression
  (for example `^`, `.*`, `\d`, `(…|…)`, `[a-z]`, `{2}`) — refused with a message saying regular
  expressions are not supported and naming the wildcards to use instead (Ruling OQ-2).
- **FR-014**: A rule MUST be refused when it forms a **loop** with existing rules (following exact
  and prefix targets, and pattern targets after substitution where they are literal).
- **FR-015**: A rule MUST be refused when it creates a **chain** (its target is another rule's
  source, or its source is another rule's target), unless the operator chooses to **flatten** —
  the earlier rule is re-pointed at the final target in the same save.
- **FR-016**: Saving a rule whose source is a live entity's current address MUST require the
  operator to confirm the shadowing ("always") or MUST be accepted as inactive while the page lives
  ("only when not found").
- **FR-017**: Saving a rule whose source is a product's or blog entry's former key MUST warn that it
  overrides the platform's own redirect.
- **FR-018**: Every rule change MUST report, before save, the warnings of FR-016/FR-017 and the
  refusals of FR-013 to FR-015 through a validation endpoint the form calls as the operator types.
- **FR-019**: A target MUST be refused when it is protocol-relative (`//`), starts with `/\`, holds
  a control character or a scheme other than `https`, or would start with `//` or `/\` after
  pattern substitution.
- **FR-020**: An absolute target MUST be refused unless its host is one of the sales channels'
  configured storefront addresses or appears on the operator's allowed-hosts list.
- **FR-021**: The storefront MUST re-check every target at match time against FR-019 and the
  allowed hosts it was given, and MUST NOT redirect when the check fails.
- **FR-022**: The channel's public redirect data MUST hold only rules whose target anonymous
  visitors may see, with source and target. A rule whose target anonymous visitors may not see MUST
  NOT appear in it in any form — no source, no identifier, no marker — because its source is
  sensitive too. Such a rule MUST still redirect a visitor who may see the target, decided by the
  backend with that visitor's own session when the address would otherwise answer "not found"; to
  everyone else the address MUST answer the same "not found" as an address with no rule (Story 1
  scenarios 7–8, Ruling OQ-6 as amended on 2026-12-17).
- **FR-022a**: On a channel closed to anonymous visitors, the channel's public redirect data MUST be
  empty; an anonymous visitor on a rule's source MUST be sent to sign-in with the old address as the
  return address, and after sign-in the rule MUST apply (Story 1 scenario 9). Because every rule of a
  closed channel is answered only where the address would otherwise be "not found", a closed
  channel MUST be documented as giving up four things: an "always" rule over a live page never
  applies; a "gone" rule answers "not found"; a 301 or 302 rule answers with its method-preserving
  equivalent (308 or 307); and a rule on a file address (an image, a download) never applies.
- **FR-022b**: The backend's visitor-dependent answer MUST be asked by address, with the visitor's
  own session; it MUST give one and the same negative answer for every negative case (no rule, a
  target hidden from this visitor, a missing target, an anonymous caller, a caller over the limit),
  MUST answer anonymous callers without looking anything up, and MUST NOT let a caller tell a hidden
  rule from no rule by the answer or, in the common case, by its timing.
- **FR-022c**: The backend's visitor-dependent answer MUST be limited to 60 requests per minute
  (burst 10), shared across the whole route and across API processes, keyed on the **visitor** and
  never on the storefront server's own address: every request MUST have room both in the visitor's
  session allowance and, when a trusted proxy forwarded the visitor's address, in that address's
  allowance, so neither a forged address nor a fresh session escapes the limit. The storefront MAY
  remember a negative answer for about 60 seconds per channel, address and visitor — one shared
  entry for anonymous visitors, one per session for signed-in visitors — and MUST NOT share a
  negative answer between a signed-in visitor and anyone else, nor reuse a positive answer at all
  (Ruling R3).

**Automatic redirects**

- **FR-023**: When a category's address changes on any sales channel where it is served, in any
  language (its slug today; under spec 214 any address key — Global, Channel or Channel × language —
  that changes its effective address), or a CMS page's address changes in any channel or language
  (its slug, a language's slug, its parent while the parent's path is included, or the
  parent-path option itself), the system MUST create "only when not found" rules from each former
  address to the entity, per channel and language where it was served, unless the operator has
  switched automatic redirects off in the settings. A lost change notification MUST NOT lose the
  rule: every change still in place 15 minutes later MUST have its rule by then (SC-006).
- **FR-024**: An automatic rule's source that equals an existing manual rule's source MUST NOT
  replace the manual rule.
- **FR-025**: Automatic rules of a deleted entity MUST be removed — but never while the module that
  owns the entity is switched off, when its entities are unknown rather than deleted.
- **FR-026**: Automatic redirects MUST be generic: another module (landing pages, #2668) MUST get
  them by registering its entity type's addresses, without a change to this module and without
  emitting anything of its own.

**Existing product and blog redirects**

- **FR-027**: Product and blog former-key redirects MUST keep their current storage, behaviour, key
  reservation, limits and `seo` dependency unchanged. They MUST appear read-only in the rule list
  (filter "Kept by products and blog") and in the export, marked as such, and MUST be ignored by
  the import.

**Import and export**

- **FR-028**: "URL redirects" MUST be an entity of the import/export centre, with export (all or
  filtered rules) and import (create, update by natural key, delete) of a CSV file of at most
  100 000 rows.
- **FR-029**: An import MUST support a dry run reporting per row: created, updated, unchanged,
  deleted, refused (with reason: invalid source, protected source, regular expression not
  supported, invalid target, off-site target, unknown target, duplicate in file, loop, chain,
  limit) and warnings (shadows a live
  page, overrides a product or blog redirect, target unavailable on the channel). Each refused row
  and each warning carries its code and a sentence in the language of the request.
- **FR-030**: Entity targets in a file MUST be addressable by the entity's id or a business key:
  product SKU, category path of slugs or the category's own address key, CMS page slug, blog entry
  slug — resolved only among the
  entities the importing administrator may see. The export MUST leave out rules whose target the
  exporting administrator may not see, and say how many.
- **FR-031**: An applied import MUST be undoable as a whole, with conflicts for rules changed since
  (Story 2 scenario 8).

**Not-found log and hits**

- **FR-032**: The storefront MUST report, per channel, addresses that answered "not found"
  (path only, normalised, no query string), excluding — after removing any language prefix — areas
  the deployment reserves and technical addresses, and excluding any address that contains `@` or a
  segment that looks like a token or identifier; the backend MUST apply the same exclusions again and
  aggregate the rest into hit count, first seen and last seen per address.
- **FR-033**: The log MUST be bounded at 20 000 addresses per channel and keep, per address, only
  the path, hit count, first seen and last seen. At the bound the least recently hit addresses are
  evicted, addresses seen only once going first, so a flood of one-off junk addresses cannot push out
  addresses that keep being requested; the number of new addresses accepted per channel per
  five-minute window is capped too, and callers other than the storefront itself MUST NOT be able to
  take more than a quarter of that window's budget. Entries not seen for the retention period (setting, default 90
  days) expire. It MUST store no IP address, user agent, cookie, referrer or customer identity
  (Ruling OQ-4).
- **FR-034**: The operator MUST be able to dismiss an entry and to create a rule from it; creating
  the rule MUST resolve the entry.
- **FR-035**: Every rule MUST show its hit count and last hit, counted by the storefront; counts are
  approximate (they may be lost on a storefront restart) and are not audited.

**Tester**

- **FR-036**: The operator MUST be able to run a list of up to 10 000 addresses (pasted or a CSV
  with optional expected targets) either **simulated** against the stored rules or **live** against
  a storefront address, and download the per-row report described in User Story 7. A simulated run
  MUST change nothing and need only the read permission; a live run needs the write permission.
- **FR-037**: A live run MUST only call (a) the origin of the channel's own configured storefront
  address — allowed automatically, so an instance whose storefront address is a staging host tests
  that host with no setup — and (b) hosts on the tester's allowed-hosts setting, which only an
  administrator with `settings:write` can change. It MUST re-check every request, each redirect hop
  included, against those two; MUST refuse an allowed-list host that resolves to a private or loopback
  address unless the deployment lists that network for outbound requests; MUST send no cookies and no
  credentials other than the tester's own configured basic credentials, and those only to the run's
  starting origin; MUST bound every request in time and in bytes read; MUST follow at most 10 hops; MUST respect a per-run limit (10 000 addresses, 50 000
  requests, one live run at a time per administrator, two per instance) and a per-second limit
  (5 requests per second per host across all runs); and MAY send HTTP basic credentials stored as a
  secret setting (Ruling OQ-5, as amended).
- **FR-037a**: The channel's own origin is taken from the channel's configured storefront address or
  the instance-wide storefront address, never from a default nobody configured; an address carrying
  credentials is not an origin. The rule is the one the crawler-file preview already applies.

**Sitemaps**

- **FR-038**: No address that a rule served to everyone would redirect on a channel (in a language)
  may be listed in that channel's backend sitemap or in the storefront's sitemap. A live page whose
  address is also the source of a visitor-dependent rule (FR-022) answers the page to every visitor
  and MUST be listed in both; saving such a rule MUST warn that it cannot hide the page. Neither
  sitemap, nor anything the storefront downloads, may reveal where a visitor-dependent rule sits
  (Ruling R2).
- **FR-039**: A rule change MUST mark the affected channels' cached sitemaps stale.

**Platform obligations**

- **FR-040**: Every rule, import, undo, not-found dismissal, test run and setting write MUST be an
  audited Command; automatic rules are created by a Command under the system actor naming the
  change that caused them.
- **FR-041**: The module MUST register its permissions (`url_redirects:read`, `url_redirects:write`),
  command-palette actions for the rule list, a new rule, the not-found log and the tester, and ship
  every string in English and Polish, with documentation pages in both languages.
- **FR-042**: With the module off, the storefront MUST apply no rule, log no "not found", count no
  hit; the sitemaps MUST be as before this feature; the admin MUST show no surface; the API MUST
  answer "module disabled"; automatic rules MUST NOT be created; and nothing MUST be deleted.
- **FR-043**: Rules MUST be platform configuration bound to sales channels, not to organisations;
  the storefront MUST receive only the rules of its resolved channel (plus all-channels rules), and
  an unresolved channel MUST receive none.

**Undo of a bulk delete (Owner ruling OD-1)**

- **FR-044**: A bulk delete of rules MUST be undoable by an operator, as a whole, for 180 days after
  it ran (Story 9, research R-22):
  - the undo restores each deleted rule with its id, values, hit count and last hit, unless the rule
    can no longer come back safely, which is then a **conflict** with its reason and is not
    restored: a rule with the same natural key exists, or on a channel that ignores case a rule
    whose source differs only in case (Owner ruling OD-2), naming it; a rule with the same id exists
    and differs; restoring it would form a loop or a chain with the rules in force (FR-014,
    FR-015); or saving it today would be refused (FR-013, FR-019 – FR-020, a missing entity target,
    a language not served, the channel limit — reached in the order the deleted rules were
    created). Every other rule is restored — the undo is partial, never all-or-nothing over the set,
    and never changes a rule that is not one of the deleted ones;
  - a restored rule keeps its creation time, so among rules of equal specificity that match the same
    address it ranks by age as it did before the delete (FR-007);
  - an undo with conflicts MAY be repeated and retries only the rules that deletion has never
    restored, so a rule restored and deleted again is not brought back; the deletion counts as
    undone only once every rule of it has been restored, and an undo that restored every rule MUST
    NOT be repeatable;
  - a rule created at the same moment as the undo on a deleted rule's source MUST end either as a
    conflict of the undo or refused itself, never as a failed undo;
  - the undo is one audited Command (FR-040) and puts the restored rules in force within the bound
    of SC-002;
  - with the module off, no undo is possible and nothing is deleted; the 180 days run on;
  - bulk enable and disable, single-rule create, update and delete, and automatic rules' own
    removal are **not** operator-undoable (Story 9 scenario 6); an import's undo stays FR-031's.

### Key Entities

- **Redirect rule** — a source (path or pattern) on a channel (or all channels) and optionally a
  language, how it matches, what it does with the query, when it applies, its status and its target
  (path, external address or entity), origin, note, enabled flag, hit count and last hit.
- **Channel redirect map** — the rules of one channel as the storefront applies them, with entity
  targets already resolved to addresses and a revision that changes whenever the outcome changes.
- **Redirect import** — one applied file: who, when, counts, and what is needed to undo it.
- **Bulk deletion** — one bulk delete of rules: who, when, how many, what is needed to undo it
  (kept 180 days), and whether it has been undone in whole or in part.
- **Not-found address** — a channel, a normalised path, hit count, first and last seen, dismissed or
  resolved by a rule.
- **Tester run** — a list of addresses, a mode (simulated or live against a storefront address), and
  a result per row.
- **Known address** — the last storefront address the module observed for an entity that keeps no
  former addresses of its own (category, CMS page, later landing pages), per channel and language;
  a difference from the entity's current address is a move, from which an automatic rule is made.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With 50 000 exact rules and 1 000 pattern/prefix rules on a channel, the storefront's
  added time per request for redirect matching stays under 1 ms at p95, and the storefront process
  holds the channel's rules in under 40 MB.
- **SC-002**: A saved rule, a deleted rule and an applied 50 000-row import are in force on every
  storefront process of the channel within 60 seconds.
- **SC-003**: A dry run of a 50 000-row file completes in under 60 seconds and reports every loop,
  chain, off-site target and live-page conflict planted in it (zero misses on the test fixture).
- **SC-004**: 100 % of old addresses in a migration map reach their final page in exactly one hop
  when tested with the tester against the storefront (fixture of 1 000 rows mixing every target
  kind, case, trailing-slash — raw and language-prefixed — encoding and query variant; repeated-slash
  variants are outside the promise, FR-010).
- **SC-005**: No URL in either sitemap of a channel is the source of a rule in force on that channel
  (checked over a fixture with "always" rules over live pages of every entity type, and with rules
  whose target only some buyers may see, which never hide a live page), and the redirect filtering
  of the two sitemaps agrees: the storefront's public map, applied to the unfiltered backend sitemap,
  gives exactly the filtered backend sitemap. (What each sitemap enumerates in the first place —
  static routes, blog addresses, the product cap — differs today and is not this criterion's.)
- **SC-006**: After a category or CMS page address change made while the module is on, 100 % of the
  former addresses still in place 15 minutes later answer one permanent redirect to the new address
  by then, with change notifications deliberately dropped in the test; with nothing dropped, within
  60 seconds.
- **SC-007**: With the module off, the storefront's answers to a fixed list of 200 addresses
  (rule sources, live pages, product former keys, unknown paths) are byte-identical in status and
  `Location` to an instance where the module was never installed — and so are they with the module
  **on and no rule defined** (Ruling OQ-3). The list includes trailing-slash variants.
- **SC-008**: An operator can turn a "not found" entry into a working redirect in under 30 seconds
  from the log.

## Assumptions

- The reference storefront (`storefront/`) is the one that applies the rules. A custom storefront
  applies them by reading the same published map and the same published matching function; a
  headless consumer that does neither simply does not redirect (documented).
- One storefront process serves a handful of channels at most; memory budgets are per channel.
- Hit counts and not-found counts are operational telemetry, not business records: approximate,
  unaudited, and lost on a storefront crash between flushes (at most one minute of counts).
- Rule sources are compared after normalisation; the original spelling is kept for display.
- Rules apply to anonymous and signed-in visitors alike, except that a rule whose target only some
  buyers may see redirects only those buyers, and only where the address would otherwise be "not
  found" (FR-022); there is no per-organisation rule.
- The deployment lists the storefront server as a trusted proxy of the backend, and a reverse proxy
  in front of the storefront sets the visitor's forwarded address, so the backend sees each
  visitor's address (FR-022c); without them the limit still applies per session, and the
  storefront's own not-found reports are treated like any outside caller's (FR-033).
- The tester's live mode is for the operator's own storefronts (production or staging); it is not a
  general crawler.

## Out of scope

- A sitemap index and lifting the storefront sitemap's 5 000-product cap (#2667). This feature only
  removes redirected addresses from whatever each sitemap lists.
- Filter-combination landing pages (#2668). This feature only provides the generic entity-address
  registration they will use for entity targets and automatic redirects.
- Moving product and blog former-key redirects into the shared rules (research R-3 says why not).
- Regular-expression rules; host-to-host redirects at the domain level (`old-shop.example` →
  `new-shop.example` is DNS/CDN configuration — a channel can only redirect requests that reach it).
- Removing redirected addresses from `llms.txt` (follow-up; noted in research R-11).

## Rulings

Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override

OQ-1 – OQ-6 were open questions of the first draft of this spec; R1 – R4 were raised by the review
of PR #2676. The ids are kept for traceability (`OQ-n`, `Rn` in research.md, plan.md and tasks.md).

- **OQ-1 — `seo` and URL redirects are independent switches.** Switching `seo` off does not stop
  the rules of this module; switching this module off does not stop the product and blog former-key
  redirects, which keep their `seo` dependency. Both modules' documentation pages say so.
- **OQ-2 — No regular expressions.** Prefix and segment wildcards (`*`, trailing `**`) only; no
  regular-expression engine and no new dependency. A source that looks like a regular expression is
  refused with a clear message, in the form and per row in an import (FR-013).
- **OQ-3 — On by default**, for new and upgraded instances. An instance with no rules answers every
  storefront request exactly as before; the upgrade note says so, and says that category and CMS
  address changes start leaving automatic redirects and that "not found" paths start being logged.
- **OQ-4 — Not-found log**: 90 days, 20 000 paths per channel, path only, with hit count, first
  seen and last seen. At the bound, least-recently-hit paths are evicted (one-off paths first), so a
  junk flood cannot push out real ones (FR-033). **Follow-up ruling (2026-12-17)**: the two-tier
  eviction (one-off paths before repeated ones, least recently hit first within each) and the cap of
  2 000 new paths per channel per five minutes are **accepted** as designed.
- **OQ-5 — Tester hosts — amended 2026-12-17 (the first ruling is overridden in part)**: the origin of
  the channel's own configured storefront address is allowed **automatically** (a staging instance
  tests itself with zero setup); the allow-list setting, changeable only with `settings:write`, lists
  only other hosts. The guards mirror the crawler-file preview, which already calls the configured
  storefront origin from the backend: origin only, no cookies or credentials (basic credentials only
  if configured for the tester), a time and byte bound; every redirect hop is re-checked against own
  origin plus allow-list; the private-address guard applies to allow-listed hosts (unless the
  deployment lists the network) and — as in the preview — **not** to the own origin. Per-run and
  per-second request limits stay (FR-037, FR-037a).
- **OQ-6 — The public per-channel map is accepted, redesigned**, and **amended on 2026-12-17**
  (review item B1), which replaced its "source-only entries" part:
  - the public map holds only rules whose target an anonymous visitor can see, with source and
    target; no other rule appears in it in any form, because a rule's source is sensitive whenever
    its target is restricted — for automatic and manual rules alike. A closed channel's public map is
    therefore empty (FR-022, FR-022a);
  - every other rule is resolved when the address would otherwise answer "not found": the storefront
    asks the backend by address with the visitor's own session; a hit returns the redirect and every
    negative the same plain "not found"; on a closed channel an anonymous visitor goes to sign-in with
    the old address as the return address (FR-022b);
  - the lookup runs only where a page would answer "not found"; its limit — 60 per minute, burst 10,
    shared across the route, as confirmed earlier that day — is keyed on the visitor, never on the
    storefront server; the storefront may remember negative answers for about 60 seconds and never
    reuses a positive one across visitors (FR-022c);
  - sitemaps never reveal a visitor-dependent rule, and the storefront never receives those rules'
    sources (FR-038, as settled by R2 below).
- **R1 — Repeated slashes and backslashes: narrow the promise.** One hop is promised for case,
  trailing-slash, encoding and query variants; repeated-slash and backslash variants take the
  storefront framework's own normalising hop first. Collapsing them at a reverse proxy or CDN is
  documented as an optional hardening step, with an nginx example (FR-010, research R-21).
- **R2 — A live page that is also a visitor-dependent rule's source is listed in both sitemaps**,
  and saving such a rule keeps warning that it cannot hide the page; sitemaps omit only the sources
  of rules served to everyone (FR-038, research R-11).
- **R3 — Negative answers are remembered per channel, address and visitor**: one key per session
  for signed-in visitors, one shared key for anonymous visitors; a negative answer is never shared
  between a signed-in visitor and anyone else (FR-022c, research R-20).
- **R4 — This section's heading line** reads as above; the rulings are not called owner rulings.

## Owner rulings

Rulings made by the owner. Unlike § *Rulings* above, these are the owner's own.

- **OD-1 — Bulk delete of URL redirect rules gets an operator undo, from the start (owner ruling,
  2026-12-17).** The undo ships with feature 213, not as a follow-up (FR-044, User Story 9). Its
  window, conflict handling and limits were designed in the amendment that records this ruling
  (research R-22); single-rule create, update and delete are not operator-undoable, and imports keep
  their own undo (FR-031).
- **OD-2 — Case in rule sources: stored as written, compared by the channel's setting (owner ruling,
  2026-12-17), option A.**
  - A rule's source is stored normalised with its **case preserved**; the natural key and its
    unique constraint are on that form.
  - On a channel where addresses ignore case (`url_redirects.case_sensitive` off), a rule whose
    source differs from an existing rule's only in case is refused as a duplicate, on save and on
    import.
  - Turning `url_redirects.case_sensitive` off on a channel is refused while case-variant duplicates
    exist on it, and the refusal lists them.
  - The validator and the graph check read the setting per channel; honouring it at match time is
    PR-2's. PR-1 (#2706) implements the storage side and records the detail in research R-5. The
    undo of a bulk delete applies the same duplicate checks (FR-044).
- **OD-3 — SC-005 is narrowed to the redirect filtering of the two sitemaps (owner ruling,
  2026-12-18).** The backend and the storefront sitemaps list different addresses today (static
  routes, blog addresses, the product cap — #2667's). What must hold is that their redirect
  filtering agrees: the storefront's public map, applied to the unfiltered backend sitemap, gives
  exactly the filtered backend sitemap. T059 asserts it.
