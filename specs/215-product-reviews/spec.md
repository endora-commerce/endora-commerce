# Feature Specification: Product reviews

**Feature Branch**: `feat/215-product-reviews`
**Feature directory**: `specs/215-product-reviews/`
**Created**: 2026-12-17
**Status**: Draft — design approved for build by the owner on 2026-12-17; the questions in
§ *Questions for the owner* are open and the design proceeds on each recommendation
**Input**: GitHub issue endora-commerce/endora-commerce#2671 — *"Product reviews module"*. Related:
the Magento SEO migration issues #2666, #2667, #2668.

## Context

Endora Commerce has no product reviews. A shop migrating from Magento 2 (core *Reviews and
Ratings*), Shopware, PrestaShop or WooCommerce:

- loses its existing reviews, which have nowhere to be imported into;
- loses **review stars in search results**: the product page's structured data carries no rating, so
  the rich result disappears and click-through drops;
- loses the user-generated content on the product page, which is ranking content in itself.

For B2B channels reviews matter less but are not irrelevant (technical products, installer and
contractor audiences); B2C channels served by the same platform need them. The feature therefore
has to be switchable per deployment (the module) and per sales channel (a setting), and it must
respect the organisation-as-tenant model (Principle XI) and sales-channel scoping (Principle XII).

## Vocabulary

| Term | Meaning in this spec |
| --- | --- |
| **Review** | One rating (1–5 stars) with an optional title and text, about one product, written in one language on one sales channel. |
| **Author** | The signed-in customer account that wrote the review. Imported reviews have no author account, only an author display name. |
| **Display name** | The name shown beside a review. Defaults to the author's first name and last-name initial; the author may change it. Never the e-mail address or the organisation name. |
| **Verified purchase** | A badge on a review whose author had, when writing it, an order containing the product (rule: FR-012). |
| **Moderation status** | `pending`, `approved` or `rejected`. Only `approved` reviews are public. |
| **Reply** | One public answer from the shop to a review, written by an operator. |
| **Review pool** | The set of sales channels whose approved reviews a channel shows. A channel either keeps its own reviews or shares one pool with every other sharing channel (FR-031). |
| **Rating summary** | Average rating, number of ratings and the 1–5 distribution for one product as seen on one channel (and, when the channel shows the page language only, in one language). |
| **Review request** | An optional e-mail asking a customer, some days after their order reached a configured status, to review what they bought. |

## Scope

In scope:

1. A new detachable module `product_reviews` (Constitution I, XVII) that owns reviews, replies,
   abuse reports, rating summaries, review requests and their opt-outs.
2. Writing, editing and deleting one's own review on the storefront (signed-in customers only).
3. Moderation: an admin queue, approve / reject / reply / delete, bulk approve and reject,
   automatic approval by setting, a blocked-terms list that forces manual moderation, admin
   notification of new pending reviews.
4. Storefront display: rating summary and paginated list on the product page, server-rendered and
   indexable; rating stars on listing tiles; a review form; the customer's own reviews in the
   account area; a statement of how reviews are verified.
5. Structured data: `aggregateRating` and `review` nested in the product's `Product` JSON-LD,
   only when the reviews are rendered on that page, never on any `Organization`.
6. Abuse reporting by signed-in shoppers.
7. CSV import of historical reviews (and export) through the existing import/export centre, with a
   dry run and a documented mapping from Magento's `review`, `review_detail`, `review_store` and
   `rating_option_vote` tables.
8. Optional review-request e-mails after an order reaches a configured status, with an opt-out.
9. Privacy: a customer's reviews are anonymised when the customer account is anonymised.
10. Domain events for notifications and later feeds; pl + en for every string; documentation in
    English and Polish.

Out of scope (each with its reason in `research.md`):

- **Photos and video in reviews** (R-16) — moderation burden, storage, personal data in images; a
  later feature on `assets_library`.
- **Guest (signed-out) reviews** — OQ-1, recommended out of v1.
- **Helpful / not-helpful votes, review sorting by helpfulness, Q&A** (R-17).
- **Multi-criteria ratings** (Magento's several rating codes per review) — imported as one
  averaged rating (R-13).
- **Search sorting and filtering by rating, a rating facet** (R-17).
- **Google Merchant Center product-ratings feed** (R-17) — the events this feature emits are what a
  later `product_feeds` change reads.
- **Machine translation of reviews**.
- **Reviews of the shop itself** (seller / organisation ratings).

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A signed-in customer reviews a product (Priority: P1)

A signed-in customer on a channel where reviews are offered opens a product page, gives 1–5 stars,
optionally a title and text, and submits. Depending on the channel's moderation setting the
review is published at once or waits for moderation. The customer sees their reviews, with their
status, in the account area, and can edit or delete each one.

**Why this priority**: without reviews nothing else in the feature has content.

**Independent Test**: with the module on and moderation set to manual, a signed-in customer submits
a review through the storefront API; it is stored `pending`, listed in the customer's own reviews,
absent from the public list; editing it keeps it `pending`; deleting it removes it.

**Acceptance Scenarios**:

1. **Given** a signed-in customer and a product available on the request's channel, **When** they
   submit a rating of 4 with a title and text, **Then** the review is stored with the request's
   channel and content language, status `pending` (manual moderation), and the customer sees it
   under *My reviews* marked *Awaiting moderation*.
2. **Given** the channel's moderation mode is *approve automatically*, **When** a review without a
   blocked term or link is submitted, **Then** it is `approved` and visible on the product page.
3. **Given** a visitor who is not signed in, **When** they open the product page, **Then** they see
   the reviews and a *Sign in to write a review* link, and no form.
4. **Given** the customer already reviewed the product, **When** they submit again, **Then** the
   submission is refused with *"You have already reviewed this product"* and a link to edit the
   existing review.
5. **Given** the channel's submission policy is *verified buyers only* and the customer has no
   qualifying order, **When** they open the form, **Then** it explains that only customers who
   bought the product can review it, and a submission is refused.
6. **Given** the customer has a qualifying order (FR-012), **When** they submit, **Then** the review
   carries the *Verified purchase* badge.
7. **Given** an approved review, **When** the author edits its rating or text and moderation is
   manual, **Then** it returns to `pending` and leaves the public list until approved again; the
   rating summary changes accordingly.
8. **Given** a product that is not available on the request's channel or not visible to the
   customer, **When** a review is submitted for it, **Then** it is refused exactly as if the product
   did not exist.

---

### User Story 2 — An operator moderates reviews (Priority: P1)

An operator with the moderation permission opens *Product reviews* (sidebar and ⌘K), sees the
pending queue, reads each review with its product, channel, language, author and verified flag,
and approves, rejects (with a reason), replies to or deletes it — one at a time or in bulk. The
same reviews appear on the product editor's *Reviews* tab and the customer's *Reviews* tab.

**Why this priority**: under manual moderation (the default) no review is published without it.

**Independent Test**: seed pending reviews; an operator with `product_reviews:moderate` approves
one, rejects one with reason *spam*, replies to the approved one; each action writes one audit entry
naming fields and codes only; an operator with `product_reviews:read` alone sees the queue but no
action buttons and gets 403 from the write routes.

**Acceptance Scenarios**:

1. **Given** pending reviews on two channels, **When** the operator opens the queue, **Then** it
   lists pending reviews oldest first, filterable by status, channel, rating, language, verified,
   reported and product.
2. **Given** a pending review, **When** the operator approves it, **Then** it becomes public on the
   channels of its pool and the product's rating summary includes it.
3. **Given** a review, **When** the operator rejects it with a reason code and an optional internal
   note, **Then** it leaves the public list, the author sees *Not published* and the reason's label
   in their account, and the internal note is visible to operators only.
4. **Given** an approved review, **When** the operator writes a reply, **Then** the reply is shown
   under the review as the shop's answer; editing and removing the reply are possible.
5. **Given** a selection of pending reviews, **When** the operator bulk-approves them, **Then** each
   is approved in its own audited write and a failure on one leaves the others approved and is
   reported by review.
6. **Given** an operator approved a review by mistake, **When** they reject it (or a rejected one,
   approve it), **Then** the status changes back and both decisions stay in the audit trail; there
   is no separate undo (research R-11).
7. **Given** a review is submitted while moderation is manual, **When** the module's admin
   notification setting is on, **Then** operators get one bell notification naming the product,
   never the review text.
8. **Given** the product editor of a product, **When** the operator opens its *Reviews* tab, **Then**
   they see that product's reviews and its summary per channel, with the same actions.
9. **Given** a scoped administrator whose reach is limited to some organisations, **When** they open
   the queue, **Then** they see only reviews written by customers of those organisations (never
   imported or anonymised reviews), and a review outside their reach answers as not found.

---

### User Story 3 — Shoppers and search engines see reviews on the product page and listings (Priority: P1)

A shopper on a channel that offers reviews sees, on the product page, the average rating and
count near the title, a distribution and the first page of approved reviews (rating, title, text,
display name, date, language, verified badge, shop reply), with further pages reachable by links.
Listing tiles show stars and the count. The page's structured data carries the rating and the
reviews shown, so search engines can display review stars.

**Why this priority**: this is the visible value of the issue — content and rich results.

**Independent Test**: with approved reviews seeded on channel A, the server-rendered HTML of the
product page on A contains the summary, the first page of reviews and a `Product` JSON-LD whose
`aggregateRating.ratingCount` equals the number the page states; on channel B (own pool) none of
A's reviews appear; with the module off the HTML contains none of it.

**Acceptance Scenarios**:

1. **Given** a product with approved reviews visible on the request's channel, **When** the product
   page is requested without JavaScript, **Then** the HTML contains the summary, the first page of
   reviews in newest-first order, and links to further pages.
2. **Given** the same page, **When** its structured data is read, **Then** the `Product` object has
   an `aggregateRating` whose value and count equal the summary shown and a `review` array of
   exactly the reviews rendered on that page; no `Organization` object carries a rating.
3. **Given** a product with no visible reviews, **When** its page is rendered, **Then** there is no
   `aggregateRating` and no `review` in the structured data and the page invites the first review.
4. **Given** channel B keeps its own reviews, **When** a product page is rendered on B, **Then**
   reviews written on channel A are absent from the list and from the summary.
5. **Given** two channels set to share reviews, **When** a review written on one is approved,
   **Then** it appears on both, and both summaries count it.
6. **Given** a channel set to show the page language only, **When** a Polish page is rendered,
   **Then** only Polish reviews are listed and the summary and structured data count only them.
7. **Given** a channel showing all languages, **When** a review in another language is listed,
   **Then** it is labelled with its language and is not translated.
8. **Given** a category listing on a channel with listing stars on, **When** it is rendered, **Then**
   each tile of a product with visible reviews shows its average as stars and its count, and a tile
   of a product without any shows nothing.
9. **Given** the reviews section, **When** it is rendered, **Then** it states how reviews are
   checked (the verification statement for the channel's policy, FR-036).
10. **Given** a review is approved, rejected, edited or deleted, **When** the storefront next
    renders that product page, **Then** the change is visible without waiting for the cache window.

---

### User Story 4 — An operator imports historical reviews (Priority: P2)

An operator migrating from another platform exports reviews to CSV (the documentation gives the
column set and a Magento 2 mapping), uploads the file in the import/export centre as *Product
reviews*, runs a dry run that reports every refused row with its reason, and then imports. Original
dates, statuses, languages, channels and shop replies are kept. Re-importing the same file creates
no duplicates.

**Why this priority**: migration is the issue's first stated loss, but the module is useful without
it.

**Independent Test**: import a 1 000-row CSV containing 3 rows with an unknown SKU and 2 with a
rating of 6 as a dry run — the report lists the 5 rows and nothing is written; import it — 995
reviews exist with their original dates; import it again — still 995.

**Acceptance Scenarios**:

1. **Given** a CSV with the documented header, **When** the operator runs a dry run, **Then** each
   row is validated (SKU known, rating 1–5, date parseable, language and channel known, status
   valid) and the report lists refused rows by spreadsheet row number with a reason; nothing is
   written.
2. **Given** the same file, **When** it is imported, **Then** each valid row becomes a review with
   its original creation date, status, language, channel, display name and optional reply; imported
   reviews have no author account and are marked as imported.
3. **Given** rows carrying a `source` and `external_id`, **When** the file is imported twice,
   **Then** the second run updates nothing it already created and reports them as skipped.
4. **Given** a row marked as verified in the source system, **When** imported, **Then** it carries
   the verified badge only if the operator set the column to true; the default is not verified.
5. **Given** an operator without `product_reviews:import`, **When** they open the import centre,
   **Then** *Product reviews* is not offered for import.
6. **Given** reviews exist, **When** an operator exports *Product reviews*, **Then** they get a CSV in
   the same column set (round-trip).
7. **Given** the module is off, **When** the import centre is opened, **Then** *Product reviews* is
   not listed and a request naming it answers as an unknown entity.

---

### User Story 5 — A shopper reports an abusive review (Priority: P2)

A signed-in shopper reports a public review as spam, offensive, off-topic, containing personal data
or other. The review stays public; operators see reported reviews in a *Reported* view with the
count and reasons, and either dismiss the reports or reject the review.

**Why this priority**: required for responsible publication of user content, but a shop can
moderate without it.

**Independent Test**: two customers report one review; the admin *Reported* view lists it with
count 2 and both reasons; dismissing clears the flag; the same customer reporting twice counts once.

**Acceptance Scenarios**:

1. **Given** a public review, **When** a signed-in shopper reports it with a reason, **Then** the
   report is stored once per shopper and review and the shopper sees *Thank you, we will check it*.
2. **Given** a visitor not signed in, **When** they look at a review, **Then** there is no report
   action (a sign-in link instead).
3. **Given** a reported review, **When** the operator dismisses the reports, **Then** it leaves the
   *Reported* view and stays public; **When** instead they reject it, **Then** it leaves the public
   list and the reports are closed.
4. **Given** the author of a review, **When** they view it, **Then** they cannot report their own
   review.

---

### User Story 6 — Customers are asked to review what they bought (Priority: P3)

When enabled, a customer whose order reached the configured status (default *completed*) receives,
after a configured delay (default 7 days), one e-mail per order listing the order's products they
have not yet reviewed, each linking to that product's review form. The e-mail carries an opt-out
link; a customer who opted out receives no further requests.

**Why this priority**: increases review volume, but is optional, off by default, and subject to the
owner's ruling on its lawful basis (OQ-3).

**Independent Test**: with requests on and delay 0, moving an order to *completed* schedules one
request; the sweep sends it once in the customer's language through the operator-editable e-mail
template; a second status change does not schedule another; after opting out, a new order schedules
nothing.

**Acceptance Scenarios**:

1. **Given** requests are on for the order's channel, **When** an order moves to the trigger status,
   **Then** one request is scheduled for the order's placing customer, due after the delay.
2. **Given** a due request, **When** the sweep runs, **Then** the e-mail is sent once, in the
   customer's preferred language on the order's channel, listing only products still available on
   that channel and not yet reviewed by that customer; if none remain, nothing is sent.
3. **Given** the customer clicks the opt-out link, **When** the page loads, **Then** they are
   opted out of review requests (not of any other e-mail) and told so; later requests are skipped.
4. **Given** a request became due long ago (the module was off or the worker stopped), **When** the
   sweep reaches it past the grace period, **Then** it is closed without sending.
5. **Given** the order is cancelled before the request is due, **When** the sweep reaches it,
   **Then** nothing is sent.

---

### User Story 7 — A customer's reviews follow their right to erasure (Priority: P1)

When a customer account is anonymised (the platform's existing erasure path), the customer's reviews
lose every link to the person: the author account and organisation are removed, and the display name
is replaced by a neutral *Anonymous customer* label. The reviews' rating and text remain unless an
operator deletes them (OQ-2). Their abuse reports, review requests and opt-out are deleted.

**Why this priority**: personal-data obligations are not optional once reviews exist.

**Independent Test**: anonymise an account with two reviews, one report and one pending request;
the reviews show *Anonymous customer* and carry no author ids, the report and request are gone, one
audit entry with counts only is recorded; anonymising while the module is off erases on the next
maintenance run after it is switched back on.

**Acceptance Scenarios**:

1. **Given** a customer with reviews, **When** their account is anonymised, **Then** each review's
   author link and organisation are cleared, the display name is cleared, and the review stays with
   its rating, text, status and verified flag.
2. **Given** the module is off at the moment of anonymisation, **When** it is switched back on,
   **Then** the daily maintenance run erases what was missed.
3. **Given** a customer deletes their own review on the storefront, **When** the deletion completes,
   **Then** the review, its reply and its reports are gone.

---

### User Story 8 — The module can be switched off and on (Priority: P2)

An operator switches *Product reviews* off on the platform modules screen. Everything it contributes
disappears — storefront summary, list, form, listing stars and structured-data rating; admin
sidebar, palette, product and customer tabs, import entity, settings group; API routes answer the
module-disabled response; workers and subscribers stop. Nothing is deleted. Switching it back on
restores everything.

**Why this priority**: constitutional (Principle XVII); also what lets a B2B-only deployment never
see the feature.

**Independent Test**: the module's off-state test suite (FR-080).

**Acceptance Scenarios**:

1. **Given** the module is off, **When** a product page is rendered, **Then** it contains no review
   markup and its `Product` JSON-LD has no `aggregateRating` and no `review`.
2. **Given** the module is off, **When** any of its routes is called, **Then** it answers 503
   `MODULE_DISABLED`; **When** it is switched on again, **Then** every review, setting and summary is
   as it was.

---

### Edge Cases

- A product is deleted or archived: its reviews are kept and hidden with the product; nothing is
  shown on other products.
- A product becomes unavailable on a channel: its reviews stay stored; the product page is gone
  there, so they are not shown; listing tiles never request summaries for hidden products.
- A configurable product with variants: reviews and summaries belong to the product shown on the
  product page, never to a variant (R-9).
- A customer moves to another organisation: existing reviews keep the organisation they were written
  under (historical attribution, like orders); the author keeps editing them under their account.
- Two organisations are merged: the merged-away organisation's reviews, reports and review requests
  are re-pointed to the surviving organisation.
- A customer account is blocked: it cannot sign in and so cannot write; its approved reviews stay
  public.
- The channel stops offering reviews (`product_reviews.channel_enabled` off): nothing is shown or
  accepted there; reviews written there remain and still count on channels sharing its pool.
- A review's rating is changed by its author while approved under automatic moderation: the summary
  is recomputed in the same write.
- The blocked-terms list matches a review under automatic moderation: the review is held `pending`
  for manual moderation, never rejected automatically.
- A review text contains a link: held for manual moderation under automatic moderation; links are
  always rendered as plain text, never as anchors.
- Rating summaries drift (a crash between writes, a manual database edit): the daily maintenance run
  recomputes and corrects them.
- Simultaneous submissions by the same customer for the same product: exactly one succeeds.
- A customer submits more than the daily cap (FR-016): refused with a retry hint.
- An imported row names a channel code or language the deployment does not have: refused in the
  dry run report.
- An imported review whose SKU is a variant SKU: attached to the variant's product.

## Requirements *(mandatory)*

### Functional Requirements

#### Module and configuration

- **FR-001**: The capability MUST be a module `product_reviews` that owns all its data, can be
  removed from a deployment without leaving references in other modules, and is switchable at
  runtime by an operator (Principle XVII).
- **FR-002**: The module MUST be installed **switched off** by default (OQ-5), so a deployment that
  upgrades sees no reviews surface until an operator switches it on.
- **FR-003**: The operator MUST be able to configure, per sales channel: whether the channel offers
  reviews (default on), the submission policy (`signed_in` | `verified_buyers`, default
  `signed_in`), the moderation mode (`manual` | `auto_approve_verified` | `auto_approve_all`,
  default `manual`), the review pool (`own` | `shared`, default `own`), the language display
  (`all` | `page_language`, default `all`), the page size (default 10, 1–50) and listing stars
  (default on).
- **FR-004**: The operator MUST be able to configure, platform-wide: a blocked-terms list, whether
  operators are notified of pending reviews (default on), review requests on/off (default off),
  the order status that triggers a request (default `completed`) and the delay in days (default 7,
  0–90).
- **FR-005**: No setting MAY make approval depend on the rating given (no "auto-approve 4 stars and
  above"): suppressing negative reviews is a misleading practice the feature must not offer.

#### Writing reviews

- **FR-010**: Only a signed-in customer MAY write a review (OQ-1); every author is a customer account
  with its organisation (company or personal, Principle XI). There MUST be no submission path
  without a resolved customer and organisation.
- **FR-011**: A review MUST hold a rating (integer 1–5, required), a title (optional, ≤ 120
  characters), a text (optional, ≤ 5 000 characters), a display name (1–60 characters, defaulted
  from the account), the request's sales channel and content language, the product, and timestamps.
  Title and text are plain text; markup is stored as typed and rendered escaped.
- **FR-012**: A review MUST be marked *verified purchase* when, at the time of writing, the author
  can read an order (the storefront's own order-visibility rule) that contains the product or one of
  its variants and is not cancelled (OQ-4). The flag is recomputed when the author edits the review
  and never set from the request.
- **FR-013**: Under `verified_buyers`, a submission without a qualifying order MUST be refused with
  `PRODUCT_REVIEW_PURCHASE_REQUIRED`.
- **FR-014**: A customer MAY hold at most one review per product, across all channels; a second
  submission MUST be refused with `PRODUCT_REVIEW_ALREADY_EXISTS`.
- **FR-015**: A submission for a product not available to the customer on the request's channel
  MUST be refused with the same not-found answer as an unknown product.
- **FR-016**: A customer MUST NOT be able to submit more than 20 reviews in 24 hours
  (`PRODUCT_REVIEW_RATE_LIMITED`, with `Retry-After`).
- **FR-017**: Under automatic moderation, a review whose title, text or display name contains a
  blocked term or a URL MUST be stored `pending`; otherwise it is stored `approved` when the mode
  allows it (`auto_approve_all`, or `auto_approve_verified` and verified).
- **FR-018**: The author MUST be able to list their own reviews with status, rejection reason label
  and reply, edit a review (which re-applies FR-012, FR-017 and moderation: an edited approved
  review under manual moderation returns to `pending`), and delete it (hard delete with its reply
  and reports).

#### Moderation

- **FR-020**: Operators MUST have a review list filterable by status, channel, language, rating,
  verified, reported, source (`storefront` | `import`) and product, sorted oldest-pending first by
  default, with the review, product, channel, language, display name, author link (when present),
  verified flag, report count and reply.
- **FR-021**: Operators with the moderation permission MUST be able to approve, reject (closed set
  of reason codes: `spam`, `offensive`, `off_topic`, `personal_data`, `not_a_product_review`,
  `other`, plus an optional internal note ≤ 1 000 characters), reply (≤ 2 000 characters, one reply
  per review, editable and removable), dismiss reports and delete a review.
- **FR-022**: Bulk approve and bulk reject (≤ 200 reviews) MUST apply one audited write per review
  and report per-review failures.
- **FR-023**: Every moderation decision MUST be correctable by the opposite decision (reject an
  approved review, approve a rejected one), itself audited; deletion is final and asks for
  confirmation. No platform undo is offered (research R-11).
- **FR-024**: Every write — submit, edit, delete, approve, reject, reply, dismiss, report, import,
  erase, request scheduling and sending, opt-out — MUST be one Command with one audit entry whose
  state names fields, codes, counts and ids only, never a title, text, display name, reply, note,
  e-mail address or the review's own tenant anchor (`audit-state.md`).
- **FR-025**: When a review enters `pending` and the notification setting is on, operators MUST be
  notified once through the admin notification bell (product name and channel, no review text);
  when `admin_notifications` is off the review is still stored.
- **FR-026**: The product editor MUST offer a *Reviews* tab and the customer detail a *Reviews* tab,
  contributed by this module, showing the record's reviews and (product) its per-channel summary.

#### Display and scoping

- **FR-030**: Every storefront read MUST be confined to the request's resolved sales channel and
  fail closed on an unresolved one (Principle XII), and MUST return only `approved` reviews of
  products available on that channel to that shopper.
- **FR-031**: A channel with pool `own` MUST show only reviews written on that channel; channels
  with pool `shared` MUST show the reviews written on any `shared` channel. A channel MUST never
  show reviews of an `own` channel other than itself.
- **FR-032**: With language display `page_language`, a channel MUST show only reviews in the page's
  content language (matching by primary language); with `all`, every language, labelled with its
  language, the page language first.
- **FR-033**: The rating summary on a page MUST be computed over exactly the set of reviews that the
  page can list (same channel pool, same language rule), so the number stated, the list and the
  structured data agree.
- **FR-034**: Public review data MUST NOT expose any customer account id, organisation id or e-mail;
  only display name, rating, title, text, language, date, verified flag and reply.
- **FR-035**: The product page MUST server-render the summary and the first page of reviews (newest
  first) and link further pages with a URL that the server renders as well; the canonical URL of
  every reviews page stays the product URL.
- **FR-036**: The reviews section MUST show a short statement of how reviews are checked, derived
  from the channel's submission policy and the verified badge (consumer-law information on review
  verification), in the page language.
- **FR-037**: Listing tiles (category, search, catalogue listings rendered by the reference
  storefront) MUST show average stars and count for products with visible reviews when the channel's
  listing-stars setting is on, using one batched read per listing page.
- **FR-038**: The product's `Product` structured data MUST carry `aggregateRating` (`ratingValue`
  rounded to one decimal, `ratingCount`, `reviewCount`, `bestRating` 5, `worstRating` 1) and a
  `review` array of the reviews rendered on that page (author name, date, rating, body) **only**
  when at least one review is visible on the page; no `Organization` or `LocalBusiness` object
  emitted anywhere MUST carry a rating.
- **FR-039**: After any write that changes what a product's public reviews or summary answer, the
  storefront's cached reads for that product MUST be invalidated.

#### Abuse reports

- **FR-040**: A signed-in shopper other than the author MUST be able to report an approved review
  once, with a reason (`spam`, `offensive`, `off_topic`, `personal_data`, `other`).
- **FR-041**: Reports MUST NOT change a review's visibility automatically; operators see reported
  reviews and their counts and can dismiss the open reports.

#### Import and export

- **FR-050**: The import/export centre MUST offer *Product reviews* for export (permission
  `product_reviews:read`) and import (permission `product_reviews:import`) while the module is
  present.
- **FR-051**: The import MUST accept the columns `sku, rating, title, body, author_name, created_at,
  language, channel, status, verified, source, external_id, reply, reply_at`; `sku`, `rating`,
  `created_at`, `language` and `channel` are required; status defaults to `approved`.
- **FR-052**: A dry run MUST validate every row and write nothing; the report lists every refused
  row with its spreadsheet row number and reason.
- **FR-053**: A row with a `source` + `external_id` already imported MUST be skipped (idempotent
  re-import).
- **FR-054**: Imported reviews keep their original `created_at`, have no author account and source
  `import`; rating summaries are recomputed for every touched product after the import.
- **FR-055**: The documentation MUST give a Magento 2 mapping (tables, status ids, store-to-channel
  mapping, multi-rating averaging) with an example query.

#### Review requests

- **FR-060**: When requests are on, an order reaching the trigger status MUST schedule at most one
  request per order, for the order's placing customer, due after the delay.
- **FR-061**: A due request MUST be sent once, through an operator-editable e-mail template in
  English and Polish, in the customer's preferred language on the order's channel; it lists only
  products available on that channel and not yet reviewed by the customer; with none, nothing is
  sent.
- **FR-062**: Each e-mail MUST carry an opt-out link; an opted-out customer receives no further
  request. The account area MUST offer the same switch.
- **FR-063**: A request found more than 14 days past due, or whose order is cancelled, MUST be closed
  without sending.

#### Privacy

- **FR-070**: On customer-account anonymisation the module MUST clear each of the customer's reviews'
  author link, organisation and display name (rendered *Anonymous customer*) and delete their
  reports, review requests and opt-out, in one audited write (OQ-2).
- **FR-071**: An anonymisation missed while the module was off MUST be caught by the daily
  maintenance run.

#### Presence

- **FR-080**: While the module is not effectively present: its API answers 503 `MODULE_DISABLED`; its
  workers and subscribers do not run; the admin shows no sidebar entry, palette action, product or
  customer tab, settings group or import entity; the storefront renders no summary, list, form,
  listing stars or rating in structured data; nothing is deleted. Switching it on restores all.
- **FR-081**: Every operator-facing and shopper-facing string MUST exist in English and Polish.
- **FR-082**: The module MUST be documented on its own page in English and Polish, including the
  import format and the Magento mapping.

### Key Entities

- **Review**: product, sales channel written on, language, rating, title, text, display name,
  status, rejection reason and internal note, verified flag, source (`storefront` | `import`),
  external source and id (import), author account and organisation (null for imported and
  anonymised reviews), report counts, timestamps (created — the original date for imports —,
  updated, status changed).
- **Reply**: the shop's single answer to a review: text, operator, timestamps.
- **Abuse report**: review, reporting customer and organisation, reason, status (`open` |
  `dismissed` | `closed`), timestamp.
- **Rating summary**: product × channel × language → count, sum, 1–5 distribution, verified count;
  derived, recomputable.
- **Review request**: order, customer, organisation, channel, due time, status (`scheduled` |
  `sent` | `skipped` | `cancelled`), opt-out token, sent time.
- **Review-request opt-out**: customer account, time.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A signed-in customer can submit a review from the product page in under one minute and
  under 3 interactions after reaching the form.
- **SC-002**: An operator can clear a queue of 50 pending reviews with bulk actions in under 2
  minutes.
- **SC-003**: For 100 % of product pages with visible reviews, the stated rating count, the rendered
  reviews and the structured data agree (asserted by the storefront conformance test).
- **SC-004**: Product pages with reviews pass Google's Rich Results test for *Review snippets* with
  zero errors.
- **SC-005**: The product page's server response time grows by no more than 50 ms at p95 with
  reviews on (one summary and one page read, both indexed), and Core Web Vitals targets (Principle
  VII) still hold.
- **SC-006**: A 10 000-row review CSV completes a dry run and an import in under 5 minutes each, and
  a second import of the same file creates zero reviews.
- **SC-007**: With the module off, zero review elements are present in storefront HTML and zero
  module routes answer anything but `MODULE_DISABLED`; after switching on, 100 % of data is back.
- **SC-008**: No audit entry written by the module contains review text, title, display name, reply,
  note or e-mail (sentinel tests).

## Assumptions

- Ratings are whole stars 1–5; half stars are a display matter only.
- Reviews are about catalogue products as the product page shows them; grouped and bundle products
  are reviewed as themselves.
- The product page and listing tiles of the reference storefront are the surfaces; a custom
  storefront uses the public API and owns its own rendering of structured data.
- "Content language" of a submission is the storefront's request language resolved against the
  channel (as every other storefront write uses).
- Moderation volume is in the tens to hundreds per day; review counts per product in the hundreds to
  low thousands at most (catalogue up to hundreds of thousands of products).
- The import/export centre's existing CSV parsing, profile-less import and dry-run path are reused.

## Questions for the owner

Each question has a recommendation; the design and tasks proceed on it. Tasks that depend on an
answer are tagged `[OQ-n]` in `tasks.md`, so a different ruling changes those tasks and no others.

### OQ-1 — Guest (signed-out) reviews

Magento allows guest reviews by default. Allowing them means an author with no account and no
organisation, an e-mail verification step against spam, a second erasure path keyed by e-mail, and
no verified-purchase check for most guests.

**Recommendation: not in v1.** Only signed-in customers write reviews (FR-010). Every transacting
customer already has an organisation (Principle XI), verification is reliable, and spam is bounded by
accounts. Imported guest reviews from Magento are still imported (as authorless reviews). A later
feature can add guest submission with e-mail verification on the returns-module guest-verification
precedent (`specs/181-guest-complaints/`).

### OQ-2 — What anonymisation does to a customer's reviews

(a) Detach the person and keep the review's rating and text (*Anonymous customer*); (b) delete the
reviews; (c) a setting choosing between them.

**Recommendation: (a)**, because the review is published content whose removal would silently change
other shoppers' information and the product's rating, while the link to the person is what the
erasure must remove; the customer can delete any review themselves before or instead (FR-018), and
an operator can delete a review that names the person in its text. The docs say so plainly.

### OQ-3 — Lawful basis of review-request e-mails

Some EU guidance treats a post-purchase review request as direct marketing that needs prior consent
(in Poland, the electronic-communications rules on unsolicited commercial information); others treat
it as a service message about the purchase with an opt-out.

**Recommendation:** ship it **off by default**, as an opt-out model with a one-click opt-out in every
e-mail and in the account, and say in the documentation that the operator decides whether their
jurisdiction requires consent before switching it on. Do not couple it to the newsletter module's
consents in v1 (no published consent read port exists; a dependency would make `newsletter`'s
switch also govern this). If the owner rules consent is required, a follow-up adds a
`newsletter` consent check as a `degrades-without` read and refuses to send without consent.

### OQ-4 — What counts as a verified purchase

(a) An order **the author placed** containing the product; (b) an order the author **may read** —
their own, or their organisation's when their organisation role holds *view organisation orders*
(the rule `orderReadPort.findByIdForCustomer` already applies); and in both, which statuses count:
any status but cancelled, or only completed.

**Recommendation: (b), any status but cancelled.** In B2B the person who uses and reviews a product is
often not the purchaser, and the organisation-wide rule is already the platform's definition of whose
orders a member may see. "Not cancelled" keeps the rule independent of operator-configured status
graphs; the badge text says *Verified purchase*, not *Verified delivery*.

### OQ-5 — Default activation on upgrade

**Recommendation: off** (FR-002). An existing B2B deployment that upgrades must not suddenly show
review forms; the operator switches the module on from the platform modules screen and each channel
can still opt out (`product_reviews.channel_enabled`).

### OQ-6 — Photos in reviews

**Recommendation: out of v1** (Scope). Magento core has no review photos, so migration parity does
not need them; they add image moderation, storage, and personal data in images. A later feature on
`assets_library` can add them without changing this data model.
