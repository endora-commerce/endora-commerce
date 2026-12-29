# Feature Specification: Product reviews

**Feature Branch**: `feat/215-product-reviews`
**Feature directory**: `specs/215-product-reviews/`
**Created**: 2026-12-17
**Status**: Draft, revision 4 — design approved for build by the owner on 2026-12-17; every question
is ruled (§ *Rulings dated 2026-12-17*, S2 and the owner's S4 ruling of the PR #2677 review included); none
is open. **Amendment of 2026-12-17** (owner ruling WL-1): an invalid or voided withdrawal link lands on an
explanatory page with a sign-in path to the account consent list (FR-068, FR-069, SC-013); its two
readings WL-1a and WL-1b were confirmed by the owner the same day
**Input**: GitHub issue endora-commerce/endora-commerce#2671 — *"Product reviews module"*. Related:
the Magento SEO migration issues #2666, #2667, #2668; the v1 exclusions are tracked in #2678
(§ *Follow-up issue*); the generic checkout slot / extension mechanism is #2681, of whose three
migration targets this feature's checkout section is one (OQ-8); moving the newsletter consents of
`specs/196-newsletter-consents/` into the communication-consent register is #2690 (ruling S4).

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
| **Verified purchase** | A badge on a review whose author, when writing it, could read an order containing the product that is paid (or placed with a deferred payment method), not cancelled, not refunded in full, and of whose lines for that product at least one unit was not returned (rule: FR-012). Re-evaluated when that order's payment status changes, or it is cancelled, refunded or returned (FR-019). |
| **Verification marker** | What a public review says about its verification — exactly one of *Verified purchase*, *Verified purchase (previous shop)*, *Imported, not verified*, *Not verified* (FR-092). |
| **Verification statement** | The text shown beside the reviews that tells consumers whether and how the shop checks that reviews come from people who bought or used the product (FR-090). |
| **Moderation status** | `pending`, `approved` or `rejected`. Only `approved` reviews are public. |
| **Reply** | One public answer from the shop to a review, written by an operator. |
| **Redaction** | An operator's edit of a review's title, text or display name to remove personal data or offensive words; the rating is never edited; the review is publicly marked as edited by the shop (FR-027). |
| **Review-request consent** | A customer's explicit, recorded agreement to receive review-request e-mails, given by ticking an unticked box at checkout or switching on an unticked toggle in the account area, and withdrawable at any time (FR-064). Stored in the platform's **communication-consent register** under the purpose `product_reviews.review_requests` (owner ruling S4). |
| **Communication-consent register** | A small, generic record of customers' consents to consent-based e-mails, one row per grant, owned by the non-deactivatable `customer_accounts` module; a module declares the purposes it e-mails under, and withdrawal works whether that module is on or off (FR-062, FR-065). |
| **Review pool** | The set of sales channels whose approved reviews a channel shows. A channel either keeps its own reviews or shares one pool with every other sharing channel (FR-031). |
| **Rating summary** | Average rating, number of ratings and the 1–5 distribution for one product as seen on one channel (and, when the channel shows the page language only, in one language). |
| **Review request** | An optional e-mail asking a customer who gave review-request consent, some days after their order reached a configured status, to review what they bought. |

## Scope

In scope:

1. A new detachable module `product_reviews` (Constitution I, XVII) that owns reviews, replies,
   abuse reports, rating summaries and review requests; review-request consents are stored in the
   communication-consent register of item 12.
2. Writing, editing and deleting one's own review on the storefront (signed-in customers only).
3. Moderation: an admin queue, approve / reject (on a stated reason only) / reply / redact / delete,
   bulk approve and reject, automatic approval by setting, a blocked-terms list that forces manual
   moderation, admin notification of new pending reviews.
4. Storefront display: rating summary and paginated list on the product page, server-rendered and
   indexable; rating stars on listing tiles; a review form; the customer's own reviews in the
   account area.
5. Structured data: `aggregateRating` and `review` nested in the product's `Product` JSON-LD,
   only when the reviews are rendered on that page, never on any `Organization`.
6. Abuse reporting by signed-in shoppers.
7. CSV import of historical reviews (and export) through the existing import/export centre, with a
   dry run and a documented mapping from Magento's `review`, `review_detail`, `review_store` and
   `rating_option_vote` tables.
8. Optional review-request e-mails after an order reaches a configured status, sent only to
   customers who gave explicit consent (checkout checkbox or account toggle), each with a withdrawal
   link.
9. Privacy: a customer's reviews are anonymised when the customer account is anonymised; operators
   can redact personal data left in a review's text.
10. Domain events for notifications and later feeds; pl + en for every string; documentation in
    English and Polish.
11. Consumer-law transparency (Directive (EU) 2019/2161 as implemented in Polish consumer law,
    enforced by UOKiK, in force since 2023): a per-channel review verification statement beside the
    reviews, a verification marker on every review, imported reviews marked as such, rejection only
    on stated grounds and never because of the rating, and an operator warning in the documentation.
12. A generic **communication-consent register** in the non-deactivatable `customer_accounts` module
    (owner ruling S4): purposes declared by registration, grant through a port, withdrawal by e-mail
    link, by the account area's consent list and by the purpose's own toggle; delivered as its own pull
    request before the review-request one. The newsletter consents are not moved into it (#2690).

Out of scope (each with its reason in `research.md`; the ones the owner ruled out of v1 are tracked
in #2678, § *Follow-up issue*):

- **Photos and video in reviews** (R-16) — moderation burden, storage, personal data in images; a
  later feature on `assets_library`.
- **Guest (signed-out) reviews** — ruled out of v1 (OQ-1).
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
5a. **Given** the customer's only order of the product is awaiting payment, or its payment failed,
   **When** they submit, **Then** the review carries no badge; **When** the order is later paid,
   **Then** the badge is granted; an order placed with a deferred payment method (trade credit,
   invoice terms) counts from placement (FR-012, ruling S2).
6a. **Given** the customer's only order of the product was returned in full (every unit of its lines
   for that product came back through a settled return) or the order was refunded as a whole,
   **When** they submit, **Then** the review carries no badge (and under *verified buyers only* it is
   refused).
6b. **Given** a review with the badge, **When** the order it was verified by is later cancelled,
   refunded as a whole, or its lines for that product are fully returned, **Then** the badge is
   re-evaluated: it stays only if another qualifying order placed before the review was written
   exists, and is removed otherwise; the review's status does not change (FR-019).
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
6a. **Given** a review, **When** the operator tries to reject it without a reason code, or with
   reason *other* and no internal note, **Then** the rejection is refused; no reason code refers to
   the rating (FR-094).
6b. **Given** a review whose text names a person or a phone number (for instance an anonymised
   customer's review), **When** an operator with the moderation permission redacts it with reason
   *personal data*, **Then** the public review shows the edited text and *Edited by the shop*, its
   rating is unchanged, and neither the review, a history store nor the audit entry keeps the
   original text (FR-027).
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
   page is requested, **Then** the response contains the summary, the first page of reviews in
   newest-first order, and links to further pages, streamed after the rest of the page, which never
   waits for them (*coordinator ruling of 2026-12-23*: a browser without JavaScript does not display
   them).
2. **Given** the same page, **When** its structured data is read, **Then** the `Product` object has
   an `aggregateRating` whose value and count equal the summary shown and a `review` array of the
   reviews rendered on that page that have a display name (an *Anonymous customer* review is counted
   but not listed, FR-038); no `Organization` object carries a rating.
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
9. **Given** the reviews section, **When** it is rendered (also with no reviews yet), **Then** it
   shows the channel's verification statement in the page language — the operator's text for that
   language, or else the built-in default for the weakest policy the visible reviews were collected
   under (FR-090).
9a. **Given** reviews with each verification marker, **When** they are listed, **Then** each shows
   exactly its marker: *Verified purchase*, *Verified purchase (previous shop)*, *Imported, not
   verified*, or *Not verified* (FR-092).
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
3. **Given** a file (every row carries the required `source` and `external_id`), **When** it is
   imported twice, **Then** the second run updates nothing it already created and reports them as
   skipped; a row missing either column is refused in the dry run.
4. **Given** a row whose `verified_at_source` column is `true`, **When** imported, **Then** the review
   shows *Verified purchase (previous shop)*; a row with the column empty or `false` shows *Imported,
   not verified*. An imported review is never shown as verified by this shop's orders.
4a. **Given** a row with an empty `author_name`, **When** imported, **Then** the review is stored
   without a name and shown as *Anonymous customer* (OQ-1 ruling).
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

### User Story 6 — Customers who consented are asked to review what they bought (Priority: P3)

When enabled, a customer who gave review-request consent and whose order reached the configured
status (default *completed*) receives, after a configured delay (default 7 days), one e-mail per
order listing the order's products they have not yet reviewed, each linking to that product's
review form. Consent is given only by an explicit act — ticking an unticked checkbox at checkout or
switching on an unticked toggle in the account area — and is recorded with its time, source and the
exact text shown. Every e-mail carries a withdrawal link; withdrawing stops every further request.

**Why this priority**: increases review volume, but is optional and off by default. The owner ruled
(OQ-3) that it requires prior consent: under the Polish Electronic Communications Law (*Prawo
komunikacji elektronicznej*, art. 398) a review request is direct marketing by e-mail.

**Independent Test**: with requests on and delay 0, a customer without consent completes an order —
nothing is scheduled; the customer ticks the checkout box on the next order — one consent record
with source *checkout* exists, and moving that order to *completed* schedules one request; the sweep
sends it once in the customer's language through the operator-editable template; the withdrawal
link withdraws the consent and a later completed order schedules nothing.

**Acceptance Scenarios**:

1. **Given** requests are on for the channel and the signed-in customer has no active consent,
   **When** they open checkout, **Then** an **unticked** checkbox asks for consent to review-request
   e-mails, separate from the terms and from any newsletter consent; **Given** they already consented,
   **Then** no checkbox is shown.
2. **Given** the customer ticks the box and places the order, **When** the placement succeeds,
   **Then** one consent is recorded with source *checkout*, the time, the channel, the language and
   the text shown; **When** they leave it unticked, **Then** nothing is recorded. Recording the
   consent never delays or fails the order; if it cannot be recorded, the customer has no consent.
3. **Given** the account area, **When** the customer switches the unticked *Review requests* toggle
   on, **Then** a consent with source *account* is recorded; switching it off withdraws it.
4. **Given** requests are on for the order's channel and the placing customer holds an active
   consent, **When** an order moves to the trigger status, **Then** one request is scheduled, due
   after the delay; without consent, nothing is scheduled.
5. **Given** a due request, **When** the sweep runs, **Then** consent is checked again; the e-mail is
   sent once, in the customer's preferred language on the order's channel, listing only products
   still available on that channel and not yet reviewed by that customer; if none remain, or the
   consent was withdrawn, nothing is sent.
6. **Given** the customer clicks the withdrawal link in an e-mail, **When** the page loads and they
   confirm, **Then** their consent is withdrawn (no other e-mail is affected), the withdrawal is
   recorded with its time and source, and they are told so; pending requests are not sent.
7. **Given** a request became due long ago (the module was off or the worker stopped), **When** the
   sweep reaches it past the grace period, **Then** it is closed without sending.
8. **Given** the order is cancelled before the request is due, **When** the sweep reaches it,
   **Then** nothing is sent.
9. **Given** the module is off, **When** checkout or the account area is rendered, **Then** neither
   the checkbox nor the toggle is shown.
10. **Given** the module is off, **When** a customer follows the withdrawal link of an earlier e-mail
   and confirms, or withdraws in the account area's consent list, **Then** the consent is withdrawn
   by the communication-consent register exactly as while on; every review route answers 503 (owner
   ruling S4).
11. **Given** the module is off and back on, **When** the sweep runs, **Then** consents granted before
   and not withdrawn meanwhile apply again; nothing was sent while it was off.
12. **Given** a withdrawal link that cannot be used — mangled or truncated, altered, sealed under a
   session key since rotated, sealed for another purpose, or issued for
   a consent that was withdrawn and has since been granted again — **When** the customer follows it, **Then** they land on the *This link no longer works*
   page in the link's language, which says only that the link no longer works and offers one primary
   action, *Sign in to manage e-mail consents*; every one of these cases shows the same page,
   word for word (FR-068, owner ruling WL-1).
13. **Given** that page and a signed-out customer, **When** they press *Sign in to manage e-mail
   consents* and sign in (with a second step if their account has one), **Then** they arrive on the
   account's *E-mail consents* list with focus on its heading, where each active consent can be
   withdrawn in one click (FR-069).
14. **Given** that page and a customer already signed in, **When** it renders, **Then** its one action
   reads *Manage e-mail consents* and goes straight to the same list, with no sign-in step (FR-069).
15. **Given** the sign-in page reached from that page, **When** its `next` value is edited to another
   origin or to a path that decodes to one, **Then** the customer is returned to the account home, never
   off the shop (FR-069).
16. **Given** a valid link for a consent that is already withdrawn and no consent for the same purpose
   is active, **When** the customer follows it and confirms, **Then** they see the same confirmation as a
   first withdrawal and nothing is written (FR-068).
18. **Given** a customer withdrew a consent, later granted the same purpose again, and follows a link
   from an e-mail sent before the withdrawal, **When** it is checked, **Then** they land on *This link no
   longer works* — not on a confirmation, since the new consent is active and that link cannot withdraw
   it — and *Manage e-mail consents* (after sign-in when signed out) shows the active consent with its
   *Withdraw* control (FR-068).
19. **Given** a customer's account was anonymised or deleted, **When** a link from an earlier e-mail is
   followed and confirmed, **Then** the usual confirmation is shown and nothing is written: no consent
   exists and nothing will be sent, so the confirmation is true and no one is sent to a sign-in for an
   account that no longer exists (FR-068).
17. **Given** `product_reviews` is off, **When** a customer follows an unusable review-request withdrawal
   link, **Then** the same page renders and its sign-in path leads to the same list (FR-062, FR-068).

---

### User Story 7 — A customer's reviews follow their right to erasure (Priority: P1)

When a customer account is anonymised (the platform's existing erasure path), the customer's reviews
lose every link to the person: the author account and organisation are removed, and the display name
is replaced by a neutral *Anonymous customer* label. The reviews' rating and text remain (owner ruling
OQ-2). Because detached text can still contain personal data (a name, a phone number), operators can
redact it (US2 scenario 6b). The customer's abuse reports and review requests are deleted; their
review-request consent is deleted by `customer_accounts`' own anonymisation, which owns the
communication-consent register.

**Why this priority**: personal-data obligations are not optional once reviews exist.

**Independent Test**: anonymise an account with two reviews, one report, one pending request and one
consent; the reviews show *Anonymous customer* and carry no author ids, the report, request and
consent are gone, one audit entry with counts only is recorded; anonymising while the module is off
erases on the next maintenance run after it is switched back on; an operator then redacts a phone
number from one of the anonymised reviews.

**Acceptance Scenarios**:

1. **Given** a customer with reviews, **When** their account is anonymised, **Then** each review's
   author link and organisation are cleared, the display name is cleared, the link to the order it
   was verified by is cleared, and the review stays with its rating, text, status and verification
   marker.
2. **Given** the module is off at the moment of anonymisation, **When** it is switched back on,
   **Then** the daily maintenance run erases what was missed.
3. **Given** a customer deletes their own review on the storefront, **When** the deletion completes,
   **Then** the review, its reply and its reports are gone.
4. **Given** an anonymised review whose text names the former author, **When** an operator redacts
   the name, **Then** the stored and public text no longer contains it, and no copy of the original
   remains in the module's data or in the audit log.

---

### User Story 8 — The module can be switched off and on (Priority: P2)

An operator switches *Product reviews* off on the platform modules screen. Everything it contributes
disappears — storefront summary, list, form, verification statement, listing stars, structured-data
rating, the checkout consent checkbox and the account consent toggle; admin sidebar, palette, product
and customer tabs, import entity, settings group; API routes answer the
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
3. **Given** the module is off, **When** checkout and the account area are rendered, **Then** there is
   no review-request consent checkbox and no consent toggle, and the checkout submits no consent;
   recorded consents are kept and apply again when the module is switched on.
4. **Given** the module is off, **When** the register's anonymous withdrawal route is called with a
   valid token, **Then** it withdraws the review-request consent; **and** every route of this module
   answers 503 `MODULE_DISABLED` — no route of it is exempt (FR-062, FR-080; owner ruling S4).

---

### User Story 9 — Shoppers are told how reviews are checked (Priority: P1)

The Omnibus Directive (EU) 2019/2161, as implemented in Polish consumer law and enforced by UOKiK
since 2023, requires a trader who gives access to consumer reviews to say whether and how it ensures
that they come from consumers who used or bought the product, and forbids presenting fake or
distorted reviews, which includes suppressing negative ones. A shopper reading reviews therefore sees
a statement of how this shop checks reviews, a marker on each review saying how it was verified, and
can trust that no review was hidden because of its rating.

**Why this priority**: a legal precondition for publishing reviews to consumers in Poland and the EU;
a shop cannot switch reviews on without it.

**Independent Test**: on a channel with policy *signed in*, the product page shows the built-in
statement in English and in Polish; the operator sets a Polish text for the channel — the Polish page
shows it and the English page still shows the default; reviews verified by order, imported as
verified at source, imported unverified and unverified show their four markers; a rejection without a
reason is refused; the automatic decision for every rating 1–5 with otherwise equal input is the same.

**Acceptance Scenarios**:

1. **Given** a channel with no operator statement, **When** the reviews section is rendered in
   English or Polish, **Then** it shows the default statement for the channel's submission policy in
   that language, beside the reviews (FR-090, FR-091).
2. **Given** an operator statement for Polish on the channel, **When** the Polish page is rendered,
   **Then** it shows that text; a language without operator text shows the default.
3. **Given** the four kinds of review, **When** listed, **Then** each shows its marker (FR-092); a
   storefront review without a qualifying order shows *Not verified*, never nothing.
3a. **Given** a `verified_buyers` channel sharing its pool with a `signed_in` channel, **When** the
   page is rendered, **Then** the built-in statement is the `signed_in` one (the weakest policy among
   the channels whose reviews the pool shows), and unverified reviews say *Not verified* (FR-090).
3b. **Given** a channel switched from `signed_in` to `verified_buyers` that still shows reviews
   written before the switch without a qualifying order, **When** the page is rendered, **Then** the
   built-in statement is the `signed_in` one until no such review is visible (FR-090).
4. **Given** a verified review whose order is later returned in full, **When** the page is rendered
   after the return is settled, **Then** the review no longer shows *Verified purchase* (FR-019).
5. **Given** any moderation mode and any review, **When** only the rating differs, **Then** the
   automatic decision is the same; and no setting, filter-wide action or reason code lets an operator
   reject reviews by rating (FR-094).
6. **Given** the module documentation in English and Polish, **When** an operator reads the
   moderation section, **Then** it warns that rejecting or hiding reviews because they are negative is
   a misleading practice under the Directive and Polish law, and explains the statement (FR-095).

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
- An order that verified a review is cancelled, refunded as a whole, or its lines for the product are
  fully returned: the badge is re-evaluated against the author's other orders placed before the
  review was written (FR-019); the review is not re-moderated.
- A partial return (some units kept): the order still counts.
- A complaint settled with money while the buyer keeps the goods: the order still counts (the buyer
  bought and used the product) — ruling OQ-7; the default verification statement says so (FR-091).
- The `returns` module is off when a review is verified: returned quantities cannot be read, so the
  order counts as if nothing was returned, and the review is re-checked by the daily maintenance run
  once `returns` is present again.
- A customer writes a review, then buys the product: the later order does not verify the review
  (verification looks only at orders placed before the review was written or last edited by its
  author).
- An anonymised author's verified review: the link to the verifying order is cleared and the marker
  is kept as it was at anonymisation; it is no longer re-evaluated.
- A customer ticks the consent box but the placement fails: no consent is recorded.
- A customer ticks the consent box, the order is placed, but recording the consent fails: the order
  is confirmed as usual, the failure is logged, no consent exists and no review request is sent; the
  customer can still consent on the account page (FR-066).
- A customer withdraws consent and later grants it again: both records are kept; the new grant counts.
- The instance's session key is rotated: every withdrawal link already sent stops working and lands on
  the *This link no longer works* page; the account consent list still withdraws (FR-068, FR-069).
- A withdrawal link is opened in one browser (a mail client's viewer) and confirmed more than 15 minutes
  later, or confirmed in another browser: the hand-off has lapsed or is missing, and the page asks the
  customer to open the link in the e-mail again (FR-068).
- The backend cannot be reached while a withdrawal link is checked or confirmed: the customer is **not**
  told the link no longer works; the confirmation page says the withdrawal could not be done right now
  and offers a retry (FR-068).
- A customer whose account was deleted or anonymised follows an old withdrawal link: the usual
  confirmation, nothing written — no consent exists and no e-mail can reach them (FR-068).
- A customer withdraws, grants the same purpose again, and then follows a link from before the
  withdrawal: *This link no longer works*, never a confirmation the new consent would contradict.
- A flood of withdrawal-link requests from one address: only that address is throttled; every other
  customer can still follow and confirm their link (FR-068).
- The operator changes the consent text through translation overrides while a checkout page with the
  old text is open: the grant's hash does not match, nothing is stored, and the failure is logged
  (FR-065, FR-066).
- A `verified_buyers` channel shares its pool with a `signed_in` channel, or switched policy while
  older unverified reviews remain visible: the built-in statement is the `signed_in` one (FR-090).
- An author moves to another organisation, or loses the role to see organisation orders, after
  writing a verified review: re-verification judges the author's **current** customer context with
  today's visibility rule, so a buyer who moved from organisation A to B can lose the *Verified
  purchase* marker on a review written under A; the review itself stays, still attributed to A
  (FR-019; coordinator ruling of 2026-12-22, superseding review S14).
- An order is placed with a deferred payment method (trade credit): it verifies from placement; an
  order awaiting payment verifies only once paid.
- An operator redacts a review and the author later edits it: the author's edit replaces the text and
  re-enters moderation as any edit; the *Edited by the shop* marker is cleared.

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
  (`all` | `page_language`, default `all`), the page size (default 10, 1–50), listing stars
  (default on) and the verification statement per language (default: none, so the built-in default
  text for the policy is shown — FR-090).
- **FR-004**: The operator MUST be able to configure, platform-wide: a blocked-terms list, whether
  operators are notified of pending reviews (default on), the order status that triggers a request
  (default `completed`) and the delay in days (default 7, 0–90); and per channel, review requests
  on/off (default off).
- **FR-005**: No setting MAY make approval or rejection depend on the rating given (no "auto-approve
  4 stars and above"): suppressing negative reviews is a misleading practice the feature must not
  offer. Made testable by FR-094.

#### Writing reviews

- **FR-010**: Only a signed-in customer MAY write a review (OQ-1); every author is a customer account
  with its organisation (company or personal, Principle XI). There MUST be no submission path
  without a resolved customer and organisation.
- **FR-010a** *(coordinator ruling of 2026-12-22, for the owner; to be confirmed)*: A session an
  administrator opened on a customer's behalf MUST NOT write, edit or delete a review, nor report one: each of
  the four is refused with `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`, before anything is validated, written
  or counted.
  The storefront shows the form as unavailable with a short reason, and no purchase marker is given or
  offered in that state. Staff act on reviews only through moderation, under their own name.
- **FR-011**: A review MUST hold a rating (integer 1–5, required), a title (optional, ≤ 120
  characters), a text (optional, ≤ 5 000 characters), a display name (0–60 characters, defaulted
  from the account; none when the account has no name or the author empties the field, shown as
  *Anonymous customer* in the reader's language — PR B3a), the request's sales channel and content language, the product, and timestamps.
  Title and text are plain text; markup is stored as typed and rendered escaped. The form shows,
  next to the display-name field, *Shown publicly as "…"* with the current value.
- **FR-012**: A review MUST be marked *verified purchase* when the author can read an order (the
  storefront's own order-visibility rule: their own, or their organisation's — and its roll-up
  subtree's — when their role allows) that (a) was placed no later than the review was written or
  last edited by its author, (b) contains the product or one of its variants, (c) is not cancelled,
  (d) is paid, or was placed with a deferred payment method (the order's payment status `deferred`,
  which `orders` assigns from the payment method's classification — trade credit, invoice terms);
  an order awaiting payment or whose payment failed does not count (ruling S2), (e) is not refunded
  in full, and (f) of whose lines for that product at least one unit was not returned through a
  settled return (owner ruling OQ-4). A complaint settled with money, in part or in full, and a
  partial return, do not disqualify (ruling OQ-7). The answer MUST NOT depend on how the money went
  back: a gateway that reports the whole payment refunded marks the order refunded, a bank transfer
  does not, so an order refunded in full still counts for a line with complaint money of which at
  least one unit was not returned. Evaluated when the author writes or edits, stored
  with the order that qualified, and never set from the request.
- **FR-013**: Under `verified_buyers`, a submission without a qualifying order MUST be refused with
  `PRODUCT_REVIEW_PURCHASE_REQUIRED`.
- **FR-014**: A customer MAY hold at most one review per product, across all channels; a second
  submission MUST be refused with `PRODUCT_REVIEW_ALREADY_EXISTS`.
- **FR-015**: A submission for a product not available to the customer on the request's channel
  MUST be refused with the same not-found answer as an unknown product.
- **FR-016**: A customer MUST NOT be able to make more than 30 review writes — submissions, edits and
  deletions together — in 24 hours (`PRODUCT_REVIEW_RATE_LIMITED`, with `Retry-After`), so a
  submit-edit-delete loop cannot flood moderation.
- **FR-017**: Under automatic moderation, a review whose title, text or display name contains a
  blocked term or a URL MUST be stored `pending`; otherwise it is stored `approved` when the mode
  allows it (`auto_approve_all`, or `auto_approve_verified` and verified).
- **FR-018**: The author MUST be able to list their own reviews with status, rejection reason label
  and reply, edit a review (which re-applies FR-012, FR-017 and moderation: an edited approved
  review under manual moderation returns to `pending`), and delete it (hard delete with its reply
  and reports).
- **FR-019**: A stored verification MUST be re-evaluated, in both directions, when something happens
  to an order that can decide it: its payment status changes (paid grants; failed revokes), it is
  cancelled (which is also how an unpaid order that expires ends), refunded in full, or has a return
  settled. A settled case also restores a marker it had removed, because a gateway can report the refund
  before the complaint it belongs to is recorded — only for the stored order that had earned the
  marker, never by looking for another; the order therefore stays recorded, unshown, on a review whose
  marker was removed. Paid grants by re-checking the unverified storefront reviews of that order's organisation
  for the order's products written after it was placed; the others revoke by re-checking the reviews
  it verifies. The daily maintenance run additionally re-checks order-verified reviews whose last
  check could not read returns or is older than 30 days, and unverified storefront reviews written in
  the last 90 days (orders stuck awaiting payment and then paid or cancelled while an event was
  missed). Re-evaluation reads the author's account as it is now: a missing, deleted, blocked or
  anonymised account does not confirm the purchase. It then asks for a qualifying order in the
  organisation the account belongs to **now**, under today's order-visibility rule; only that grants
  a marker or moves it to another order. When it finds none and the stored verifying order belongs to
  **another** organisation, that one order is asked: the marker stays while the order itself still
  meets (c) – (f), and is removed otherwise. So a customer who moved to another organisation keeps the
  marker while the verifying order is still good. Losing access removes a marker that rests on an
  order of the author's own organisation; a marker that rests on another organisation's order — a
  subsidiary's, or a former organisation's — follows that order alone, and no other order of that
  organisation is looked for when it stops qualifying; the author's next edit does (research R-5a;
  *coordinator ruling of 2026-12-22*, superseding review S14 and the "current context" ruling). When
  returns cannot be asked, nothing is granted, and a marker is removed only for what the order alone
  shows: cancelled, or not paid. It changes only the verification marker and the summary's verified
  counts, never the moderation status. A change is one audited system write.

#### Moderation

- **FR-020**: Operators MUST have a review list filterable by status, channel, language, rating,
  verified, reported, source (`storefront` | `import`) and product, with the review, product, channel,
  language, display name, author link (when present), verification marker, report count and reply.
  The *Pending* queue is sorted oldest first and offers **no rating filter or rating sort**; the
  rating filter and sorts are offered on the other tabs, where no bulk decision is offered while a
  rating filter or a rating sort is active (FR-094). The queue shows the age of its oldest pending review.
- **FR-021**: Operators with the moderation permission MUST be able to approve, reject (a reason code
  is required, from the closed set `spam`, `offensive`, `off_topic`, `personal_data`,
  `not_a_product_review`, `other`; an internal note ≤ 1 000 characters is optional, and required
  with `other`), reply (≤ 2 000 characters, one reply per review, editable and removable), redact
  (FR-027), dismiss reports and delete a review.
- **FR-022**: Bulk approve and bulk reject (≤ 200 reviews) MUST apply one audited write per review
  and report per-review failures.
- **FR-023**: Every moderation decision MUST be correctable by the opposite decision (reject an
  approved review, approve a rejected one), itself audited; deletion is final and asks for
  confirmation. No platform undo is offered (research R-11).
- **FR-024**: Every write — submit, edit, delete, approve, reject, reply, redact, dismiss, report,
  import, erase, re-verification, request scheduling and sending, consent grant and withdrawal — MUST
  be one Command with one audit entry whose state names fields, codes, counts and ids only, never a
  title, text, display name, reply, note, consent text, e-mail address or the review's own tenant
  anchor (`audit-state.md`).
- **FR-025**: When a review enters `pending` and the notification setting is on, operators MUST be
  notified through the admin notification bell (product name, channel and the age of the oldest
  pending review, no review text) — at most once per review per day, however often its author edits
  it; when `admin_notifications` is off the review is still stored.
- **FR-026**: The product editor MUST offer a *Reviews* tab and the customer detail a *Reviews* tab,
  contributed by this module, showing the record's reviews and (product) its per-channel summary.
- **FR-027**: Operators with the moderation permission MUST be able to redact a review — replace its
  title, text or display name (an empty display name renders *Anonymous customer*) — with a reason
  code (`personal_data`, `offensive`, or `other` with an internal note), for any review including
  authorless ones. The rating MUST NOT be editable by an operator. A redacted review is publicly
  marked *Edited by the shop*. The original text MUST NOT be kept anywhere by the module — not on the
  review, not in a history store, not in the audit entry, which records the changed field names and
  the reason code only (owner ruling OQ-2; research R-15). The audit entry MUST record who redacted
  (the acting administrator), when, the reason code and the changed field names, and MUST NOT contain
  the original or the new text. The documentation tells operators that a
  redaction removes data and must not change the review's meaning (FR-095).
- **FR-028**: The admin summaries MUST show, per product and channel, the rating distribution of
  rejected reviews beside that of approved ones, so a pattern of rejecting low ratings is visible
  (FR-094).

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
  only display name, rating, title, text, language, date, verification marker, edited-by-the-shop
  marker and reply.
- **FR-035**: The product page MUST server-render the summary and the first page of reviews (newest
  first) and link further pages with a URL that the server renders as well; the canonical URL of
  every reviews page stays the product URL. The reviews are part of the page's response but MUST NOT
  delay it: they are streamed after the rest, so a browser without JavaScript does not display them,
  and a slow or failed read costs only their own section (*coordinator ruling of 2026-12-23*).
- **FR-036**: The reviews section MUST show the channel's verification statement (FR-090) in the
  page language, beside the reviews, also when the product has no reviews yet.
- **FR-037**: Listing tiles (category, search, catalogue listings rendered by the reference
  storefront) MUST show average stars and count for products with visible reviews when the channel's
  listing-stars setting is on, using one batched read for each 60 products of a listing page; the stars link to the
  product page's reviews section (`#reviews`), where the verification statement is shown. Since
  issue #3053 the tiles of the built-in home page and of a blog article's related products show them
  too, with one read for the page, streamed so that the page never waits for it.
- **FR-038**: The product's `Product` structured data MUST carry `aggregateRating` (`ratingValue`
  rounded to one decimal, `ratingCount`, `reviewCount`, `bestRating` 5, `worstRating` 1) and a
  `review` array of the reviews rendered on that page **that carry an author name** (an anonymous
  review is counted in `aggregateRating` but not listed as a `Review` without an author) **only**
  when at least one review is visible on the page; no `Organization` or `LocalBusiness` object
  emitted anywhere MUST carry a rating.
- **FR-039**: After any committed write that changes what a product's public reviews or summary
  answer — submit, edit, delete, approve, reject, reply set or removed, redaction, re-verification,
  erasure, import — the storefront's cached reads for the products concerned MUST be invalidated; a
  change to any of the module's channel settings (statement, pool, language display, page size,
  `channel_enabled`, listing stars, policy, moderation mode) MUST invalidate every product read.

#### Abuse reports

- **FR-040**: A signed-in shopper other than the author MUST be able to report an approved review
  once, with a reason (`spam`, `offensive`, `off_topic`, `personal_data`, `other`).
- **FR-041**: Reports MUST NOT change a review's visibility automatically; operators see reported
  reviews and their counts and can dismiss the open reports.

#### Import and export

- **FR-050**: The import/export centre MUST offer *Product reviews* for export (permission
  `product_reviews:read`) and import (permission `product_reviews:import`) while the module is
  present. Both are refused to an administrator whose product visibility is narrowed (spec 202). An
  organisation-scoped administrator exports only the reviews of the organisations they reach (no
  authorless rows), under the same tenant context as the list; import, which writes authorless rows,
  is refused to an organisation-scoped administrator.
- **FR-051**: The import MUST accept the columns `sku, rating, title, body, author_name, created_at,
  language, channel, status, verified_at_source, source, external_id, reply, reply_at`; `sku`,
  `rating`, `created_at`, `language`, `channel`, `source` and `external_id` are required; status
  defaults to `approved`; `verified_at_source` defaults to `false`; an empty `author_name` imports an
  anonymous review. A row imported as `rejected` gets reason `other` with the system note *Rejected
  in the source system; imported.*
- **FR-052**: A dry run MUST validate every row and write nothing; the report lists the
  refused rows with their spreadsheet row numbers and reasons, the first 5,000 of them, and counts the
  rest (coordinator, 2026-12-23).
- **FR-053**: A row whose `source` + `external_id` was already imported MUST be skipped (idempotent
  re-import, unconditional because both columns are required); a row with `source = endora` whose
  `external_id` is the id of an existing review of this instance is a duplicate too.
- **FR-054**: Imported reviews keep their original `created_at`, have no author account and source
  `import`; they are shown *Verified purchase (previous shop)* when `verified_at_source` is true and
  *Imported, not verified* otherwise, are never verified against this shop's orders and never
  re-evaluated; rating summaries are recomputed for every touched product after the import.
- **FR-055**: The documentation MUST give a Magento 2 mapping (tables, status ids, store-to-channel
  mapping, multi-rating averaging) with an example query.

#### Review requests

- **FR-060**: When requests are on for the order's channel, an order reaching the trigger status
  MUST schedule at most one request per order, for the order's placing customer, due after the delay
  — and only when that customer holds an active review-request consent at that moment.
- **FR-061**: A due request MUST be sent once, through an operator-editable e-mail template in
  English and Polish, in the customer's preferred language on the order's channel, only if the
  customer's consent is still active; it lists only products available on that channel and not yet
  reviewed by the customer, whose purchase would count as verified (FR-012 (d)–(f)); with none, nothing
  is sent.
  While the operator has the e-mail switched off, no mail server is configured or the channel has no
  storefront address, a due request waits, holds back no other channel's, and is not recorded as sent.
  A process that dies between the mail server's acceptance and the commit sends that e-mail again.
- **FR-062**: Each e-mail MUST carry a consent withdrawal link that withdraws the consent without
  signing in; the account area MUST offer the same toggle while the module is on, and the account
  area's consent list (the register's) at all times. A withdrawal stops every request not yet sent.
  The withdrawal link, its page and the consent list belong to the communication-consent register in
  `customer_accounts`, which cannot be switched off, so they work whether this module is on or off;
  this module's own presence gate has no exception (owner ruling S4).
- **FR-063**: A request found more than 14 days past due, or whose order is cancelled, MUST be closed
  without sending.
- **FR-064**: Consent MUST be given only by an explicit act of the customer: an **unticked** checkbox
  at checkout (shown to a signed-in customer only while requests are on for the channel and the
  customer holds no active consent) or an **unticked** toggle in the account area. It is never
  pre-ticked, never bundled with accepting terms or a newsletter consent, and never inferred from a
  purchase (owner ruling OQ-3). It holds on the sales channel it was given on and allows no e-mail from
  another; the link of an e-mail withdraws the consent of its own channel. It names the sender: while the
  shop has not stated the sender's legal name and the privacy policy's address for a channel, the consent
  is not offered there and nothing is sent, and it stops counting while that name is another one
  (coordinator, 2026-12-23).
- **FR-065**: Each consent MUST be stored in the communication-consent register under the purpose
  `product_reviews.review_requests`, which this module declares by registration, and read and written
  only through the register's port; it MUST be stored with the time it was given, its source (`checkout` |
  `account`), the sales channel, the language, the exact text shown — the text as resolved with the
  deployment's translation overrides (spec 206) — the sender's legal name, the text and the privacy policy
  address shown under it, and the SHA-256 hash of what was shown; the client sends the hash of
  the text it displayed, and a grant whose hash does not match the current text is refused and
  nothing stored (at checkout: logged per FR-066). A withdrawal is stored with its time and source
  (`email_link` | `account`). Records are kept as a history: a renewed consent is a new record.
- **FR-066**: Recording a checkout consent is a separate write after the order is placed and MUST NOT
  delay, change or fail the placement. The buyer whose order is already placed waits at most 3 seconds for
  it before the confirmation page opens. When it cannot be recorded, the failure is logged (without the
  consent text or any personal data beyond ids), the customer has no consent and receives no review
  request, and the account-area toggle still lets them consent (ruling OQ-8).
- **FR-067**: The documentation (EN, PL) MUST state that review requests require prior consent and
  cite the Polish Electronic Communications Law (*Prawo komunikacji elektronicznej*, art. 398) as the
  reason.
- **FR-068**: A withdrawal link that cannot withdraw MUST never end on a bare error (owner ruling WL-1).
  Every failure class — the token is unreadable (malformed, truncated, over-long), tampered with,
  sealed under a session key since rotated, sealed for another purpose, or it was issued for a consent that is withdrawn while a later consent for the
  same purpose is active (superseded) — MUST land on **one** storefront page, *This link no longer works*, answered `200`,
  marked not indexable and not cached. The page MUST say only that the link no longer works: not which
  class occurred, not whether an account, a consent or a purpose exists, and the same words, status and
  headers for every class. The failure MUST be detected when the link is followed, before any
  confirmation is asked for, and again when the withdrawal is confirmed. A backend that cannot be
  reached is not a failure class: the customer is told the withdrawal could not be done right now and
  may retry, never that the link no longer works. A valid link for a consent already withdrawn, with no consent
  for that purpose active, is **not** a failure: confirming it shows the same confirmation as a first
  withdrawal and writes nothing. Nor is a link whose consent row is gone because its account was
  anonymised or deleted: no consent exists and nothing will be sent, so the confirmation is true. The
  link check and the withdrawal are throttled per visitor address, never per storefront server, so no
  one visitor's requests can deny withdrawal to others. A consent whose purpose is no longer registered stays withdrawable
  (`contracts/communication-consents.md` §1) and is not a failure either. The page belongs to the
  communication-consent register and renders whether `product_reviews` is on or off (FR-062).
  A storefront hand-off that expired or is missing says nothing about the link: the withdrawal page then
  asks the customer to open the link in the e-mail again, and never says that it no longer works.
- **FR-069**: The page MUST be shown in the customer's language, chosen from the link (its URL language
  prefix, set by the sender to the e-mail's language) and, failing that, from the request, by the
  storefront's existing URL-language rule. It MUST offer exactly one primary action (none to a signed-in
  account without access to the channel, `contracts/communication-consents.md`): for a signed-out
  visitor *Sign in to manage e-mail consents*, which goes through sign-in (and its second step or
  forced set-up, where the account has one) and returns to the account's *E-mail consents* list with
  focus on its heading; for a signed-in customer *Manage e-mail consents*, which goes straight
  there. The return address MUST be a fixed same-origin path the page builds itself, never a value read
  from the request, and MUST pass the sign-in's same-origin validation (`storefront/lib/auth/next-path.ts`)
  on every hop, so that the page can never become an open redirect.

#### Privacy

- **FR-070**: On customer-account anonymisation the module MUST clear each of the customer's reviews'
  author link, organisation, display name (rendered *Anonymous customer*) and the link to the
  verifying order, keep the rating, text, status and verification marker, and delete the customer's
  reports and review requests, in one audited write (owner ruling OQ-2). The review-request consent
  records are deleted by `customer_accounts`' own anonymisation, which owns the register.
- **FR-071**: An anonymisation missed while the module was off MUST be caught by the daily
  maintenance run after the module is switched back on; until then the former author's display name
  stays stored (shown nowhere, since the module is off), and the documentation says so. Removing the
  module with a hard uninstall drops its tables.
- **FR-072**: The daily maintenance run MUST apply retention: dismissed and closed abuse reports and
  finished review requests (`sent`, `skipped`, `cancelled`) are deleted 180 days after they closed,
  and a rejected review's internal note is cleared 365 days after the rejection. Consent records (the
  register's) are kept while the account exists, as the proof of consent and of its withdrawal.

#### Presence

- **FR-080**: While the module is not effectively present: its API answers 503 `MODULE_DISABLED`; its
  workers and subscribers do not run; the admin shows no sidebar entry, palette action, product or
  customer tab, settings group or import entity; the storefront renders no summary, list, form,
  verification statement, listing stars, rating in structured data, checkout consent checkbox or
  account consent toggle; nothing is deleted. Switching it on restores all. The communication-consent
  register is not part of the module and stays available (FR-062).
- **FR-081**: Every operator-facing and shopper-facing string MUST exist in English and Polish.
- **FR-082**: The module MUST be documented on its own page in English and Polish, including the
  import format and the Magento mapping.

#### Consumer-law transparency (Directive (EU) 2019/2161; Polish implementation)

- **FR-090**: Wherever reviews are shown on the product page, the storefront MUST show a review
  verification statement saying whether and how the shop checks that reviews come from consumers who
  bought or used the product. The operator MAY set the statement per channel and per language
  (`product_reviews.verification_statement`); a language without operator text MUST show the built-in
  default for the **weakest** submission policy that the visible reviews were collected under: the
  `verified_buyers` statement only when every channel whose reviews the pool shows is
  `verified_buyers` **and** no visible storefront review is unverified; otherwise the `signed_in`
  statement (PR #2677 review B1).
- **FR-091**: The built-in default statements MUST describe what the system actually does: who can
  write a review; what *Verified purchase* means — an order in this shop, by the author or, where
  their role allows, by their organisation, that is paid or placed with a deferred payment method
  (an order awaiting payment or with a failed payment does not count), not cancelled, not refunded in
  full and whose lines for the product were not fully returned, while a complaint settled with money
  where the buyer keeps the goods, and a partial return, do **not** remove the badge (rulings OQ-7,
  S2); how imported reviews are marked; how reviews are moderated (one clause per moderation mode);
  and that reviews are rejected only for the listed reasons — every reason code, *other* included —
  and never because of their rating. The statement and the rule MUST be derived from one shared
  definition, so that a change to one without the other fails a test.
- **FR-092**: Every public review MUST carry exactly one verification marker, exposed by the public
  API and rendered on the page: *Verified purchase* (verified by an order, FR-012), *Verified
  purchase (previous shop)* (imported with `verified_at_source`), *Imported, not verified* (imported
  otherwise), or *Not verified* (a storefront review without a qualifying order). A review edited by
  the shop additionally shows *Edited by the shop* (FR-027).
- **FR-093**: Verification MUST be evaluated when the author writes and stored, and re-evaluated on
  the events of FR-019; a granted or revoked badge appears on the storefront once the re-evaluation is
  processed (seconds after the event), and, for an event missed while the module or a publisher was
  off, by the daily run within its re-check windows (FR-019).
- **FR-094**: A rejection MUST carry a reason code (FR-021); no reason code refers to the rating. No
  moderation path — automatic decision, operator action, bulk action, setting — MAY take the rating
  as input: the automatic decision is a function of the moderation mode, the verification and the
  hold rules only; bulk actions act on explicitly selected reviews, with no "reject everything
  matching the filter" action, and neither bulk approve nor bulk reject is offered while the list is
  filtered or sorted by rating; the settings manifest declares no rating-related setting.
- **FR-095**: The module documentation (EN, PL) MUST warn operators that rejecting, hiding or
  redacting reviews because they are negative is a misleading practice under the Directive as
  implemented in Polish law (UOKiK), explain the verification statement and the operator's
  responsibility for a custom text (including on shared pools), list the rejection reasons, and warn
  that setting `verified_at_source` asserts that the previous shop verified each purchase — the
  operator must hold evidence of that (the source system's verified flag or order match) before
  importing it.

### Key Entities

- **Review**: product, sales channel written on, language, rating, title, text, display name,
  status, rejection reason and internal note, verification (basis `order` | `source` | none, the
  verifying order, last check), redaction (reason, time, operator), source (`storefront` | `import`),
  external source and id (import), author account and organisation (null for imported and
  anonymised reviews), report counts, timestamps (created — the original date for imports —,
  updated, status changed).
- **Reply**: the shop's single answer to a review: text, operator, timestamps.
- **Abuse report**: review, reporting customer and organisation, reason, status (`open` |
  `dismissed` | `closed`), timestamp.
- **Rating summary**: product × channel × language → count, count with text, sum, 1–5 distribution,
  verified count, count of unverified storefront reviews; derived, recomputable.
- **Review request**: order, customer, organisation, channel, due time, status (`scheduled` |
  `sent` | `skipped` | `cancelled`), sent time.
- **Review-request consent** (in the register, owned by `customer_accounts`): customer account,
  purpose code, time given, source, channel, language, text shown and its hash, withdrawal time and
  source; a withdrawal link token derived from the consent (no stored token).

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
  VII) still hold. For a signed-in viewer on a `verified_buyers` channel, the eligibility read (one
  orders query and at most 20 returns reads) fits within a further 30 ms at p95; on `signed_in`
  channels it is not computed at page render (research R-5).
- **SC-006**: A 10 000-row review CSV completes a dry run and an import in under 5 minutes each, and
  a second import of the same file creates zero reviews (every row carries `source` and
  `external_id`, which are required).
- **SC-007**: With the module off, zero review elements are present in storefront HTML and zero
  module routes answer anything but `MODULE_DISABLED`; after switching on, 100 % of data is back.
- **SC-008**: No audit entry written by the module contains review text, title, display name, reply,
  note, consent text or e-mail (sentinel tests), including the redaction entry, which holds neither the
  original nor the new text.
- **SC-009**: 100 % of product pages that show reviews show a verification statement in the page
  language, and 100 % of listed reviews show the marker their stored verification implies (storefront
  tests over all four kinds).
- **SC-010**: For every moderation mode, the automatic decision is identical across ratings 1–5 for
  otherwise identical input (property test over the full input space), and 0 rejections are accepted
  without a reason code.
- **SC-011**: A review's badge follows its verifying order: granted within one minute of the order's
  payment being processed, revoked within one minute of the order being cancelled, refunded in full,
  fully returned or its payment failing; for an event missed while the module or its publisher was
  off, within the daily run's re-check windows (FR-019). The one-minute grant covers reviews written
  under the order's own organisation; a review written under an organisation above it in the roll-up
  (an author who sees the subsidiary's orders) is granted by the daily run, within a day.
- **SC-012**: 0 review-request e-mails are sent to a customer without an active consent recorded
  before the send (sweep tests), and 100 % of consents have a time, source, language and text.
- **SC-013**: For 100 % of withdrawal-link failure classes (FR-068), a storefront test shows the same
  *This link no longer works* page in the link's language, identical across classes, with a path to the
  *E-mail consents* list in one click when signed in and one click plus sign-in when signed out — with
  `product_reviews` on and off.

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

## Rulings dated 2026-12-17

Every question is ruled. OQ-1, OQ-4, OQ-5 and OQ-6 were relayed from the migration session on
2026-12-17; OQ-2, OQ-3 and S4 of the PR #2677 review are **owner rulings** of 2026-12-17 (S4
superseding an earlier on-behalf S4 / S4a); OQ-7, OQ-8, S2 and S2a were **made on the owner's behalf;
owner informed, no override** (2026-12-17). WL-1 is an **owner ruling** of 2026-12-17, recorded as an
amendment after the feature merged. A ruled question
no longer tags tasks in `tasks.md`; the tasks that carry a ruling out cite the FR it produced.

### OQ-1 — Guest (signed-out) reviews — ruled: as recommended

Only signed-in customers write reviews (FR-010); every author is a customer account with its
organisation (Principle XI). Each channel may additionally require verified buyers
(`submission_policy = verified_buyers`, FR-003, FR-013). Imported reviews may be anonymous
(FR-051: an empty `author_name` imports a review shown as *Anonymous customer*). Guest submission
with e-mail verification is a later feature (the `specs/181-guest-complaints/` precedent).

### OQ-2 — What anonymisation does to a customer's reviews — owner ruling: as recommended, plus redaction

When an account is anonymised the review stays, the person is detached, and the rating and text are
kept and shown as *Anonymous customer* (FR-070). Because detached text can still hold personal data
(a name, a phone number), operators get a redaction action (FR-027): a Command, audited with the
changed field names and a reason code only. **Decided** (research R-15): the audit state does not
keep the redacted original, and no value store keeps it either — `specs/conventions/audit-state.md`
list 2 excludes free text from tenant-scoped audit state, and a §3 value store holding the original
would defeat the redaction it records.

### OQ-3 — Lawful basis of review-request e-mails — owner ruling: consent, not opt-out

Review-request e-mails go only to customers who gave explicit consent: an unticked checkbox at
checkout and an unticked toggle in the account area (FR-064). Every e-mail carries a withdrawal link
(FR-062). The feature stays off by default. The documentation cites the Polish Electronic
Communications Law (*Prawo komunikacji elektronicznej*, art. 398) as the reason (FR-067). Consent is
stored with its time, source, channel, language and the text shown, on the model of
`specs/196-newsletter-consents/`'s subscriber consents — since the owner's S4 ruling in the
communication-consent register of `customer_accounts` (research R-28, R-31; the newsletter's table is
still not reused). The checkout checkbox is a presence-gated
storefront section plus a separate consent write after placement, with no change to `orders`
(research R-29; ruling OQ-8 below).

### OQ-4 — What counts as a verified purchase — ruled: as recommended, plus a returns condition

An order the author may read (their own, or their organisation's when their role allows), any
status but cancelled — **and** not an order refunded in full or whose lines for that product were
returned in full (FR-012 (e), (f)). (Ruling S2 later added that the order must be paid or placed with
a deferred payment method.) Decided in research R-5: `orders` answers the candidate orders (its own facts:
visibility, cancellation, whole-order refund status, the product's line quantities) through a new
`orderReadPort` read; `product_reviews` subtracts the returned quantities that `returns` publishes
through its existing `returnRefundReadPort.listReturnedQuantities`, as a `degrades-without` edge.
No module reads another's tables. Verification is stored at writing and re-evaluated when the
verifying order is cancelled, refunded or returned (FR-019, research R-5a).

### OQ-5 — Default activation on upgrade — ruled: off

`product_reviews.enabled` defaults to `false` (FR-002).

### OQ-6 — Photos and the other v1 exclusions — ruled: out of v1

No photos, helpful votes, Q&A, rating sort or Google Merchant ratings feed in v1. They are listed in
§ *Follow-up issue*.

### OQ-7 — A complaint settled with money — ruled: as recommended (made on the owner's behalf; owner informed, no override)

A complaint settled with money where the buyer keeps the goods (`returns`'
`listPriceReductions`) does **not** remove the verified-purchase badge; only a full return or a full
refund of that product's lines does (FR-012 (d), (e)). *Clarified on 2026-12-22:* complaint money keeps the badge
whether it covers part of the price or all of it, and whether it went back by bank transfer or through a
gateway; "a full refund" above is one made without a complaint. A buyer compensated for a defect bought and
used the product, which is what the Directive's verification is about, and treating them as
unverified would systematically strip the badge from critical reviews. The default verification
statement says this in English and Polish, so the shop's published description matches what the
code does, and one shared rule definition feeds both the verification service and the statement,
with a test that fails when they diverge (FR-091; research R-27).

### OQ-8 — The checkout consent checkbox — ruled: as recommended (made on the owner's behalf; owner informed, no override)

No checkout extension point exists today (research R-29). The checkout page
(`storefront/app/(commerce)/checkout/page.tsx`) gains a reviews section shown only while the module is
on, the pattern it already uses for `related_payers` and `quote_requests`; after a successful
placement a separate call records the consent; `orders` and the placement are untouched. The call
fails safe: no consent row means no e-mail, the buyer can still consent on the account page, and the
failure is logged (FR-066). A generic checkout slot / extension mechanism is tracked in **#2681**;
this section is one of its three migration targets and moves into it unchanged when it exists.

### S2 — An unpaid order and the badge — ruled: option A (made on the owner's behalf; owner informed, no override)

Raised by the PR #2677 review. An order earns *Verified purchase* only once it is paid, or once it
was placed with a deferred payment method — the order's payment status `deferred`, which `orders`
assigns at placement (today `credit_limit` only; S2a). `awaiting_payment` and `failed` orders do not count (FR-012 (d)). Re-verification
runs in both directions on payment-status events: paid grants, failed (or a cancellation, which is
how an unpaid order expires) revokes (FR-019). The daily repair run also covers reviews whose order
was stuck awaiting payment. The default statement and `PRODUCT_REVIEW_VERIFICATION_RULE` say so.
Research R-5, R-5a: `orders` gains one additive event, `order.payment_status_changed.v1`, because an
operator's or a settlement's payment-status change announced nothing until now (also review S3).

### S4 — Withdrawing consent while the module is off — OWNER ruling (2026-12-17): a core communication-consent register

**Supersedes** the earlier S4 ruling (option A, the anonymous withdrawal route of this module through
`ctx.ungatedRoutes`) and its criterion ruling S4a, and with them the D-36b documentation widening
(former task T102a): all three are withdrawn. The re-review at `de1e7fffcb` had found that an ungated
route in this module conflicts with Constitution XVII (NN), whose only exception is the activation
control; this ruling leaves XVII untouched.

Review-request consent is stored and withdrawn in a **non-deactivatable core module**, not in
`product_reviews`:

- A small, generic **communication-consent register** — purpose code, customer, granted / withdrawn,
  time, source, plus the text and hash of FR-065 — lives in `customer_accounts`, which cannot be
  switched off and already holds a customer's communication preferences (research R-31 confirms the
  owner and the dependency direction).
- `product_reviews` declares its purpose (`product_reviews.review_requests`) by **registration**, never
  by a hand-kept list, and reads and writes consent only through the register's port. The checkout
  section and the account-page toggle go through this module's routes, which call that port.
- The anonymous withdrawal link and its confirm page, and an account-area consent list, belong to the
  register, so they work whether reviews is on or off; this module's own gate has no exception.
- While reviews is off its purpose is unused: nothing is sent and the consents stay valid; on
  re-activation they apply again — lawful, because withdrawal was available the whole time.
- The register is designed for other consent-based e-mails to declare purposes later. The newsletter
  consents of `specs/196-newsletter-consents/` are **not** migrated: follow-up issue #2690.
- Delivered inside this feature as its own task group and pull request (**PR R**, a `customer_accounts`
  PR before PR E), not as a separate spec — research R-31 records why. `customer_accounts` gets its
  own changeset and its documentation in English and Polish. The off-state test: reviews off,
  withdrawal through the register's route works, every reviews route answers 503.

Contract: `contracts/communication-consents.md`.

### WL-1 — An invalid or voided withdrawal link — OWNER ruling (2026-12-17)

The owner's condition, recorded verbatim from the owner's representative:

> "An invalid or voided withdrawal link (key rotation, tampering, expiry) must never end on a bare
> error. It lands on a page that explains, in the customer's language, that the link no longer works
> and gives a one-click path to sign in, then straight to the consent toggle on the account page (with
> a return URL). Add a test for that page."

What it produced: FR-068, FR-069, SC-013, acceptance scenarios 12–19 of User Story 6, research R-32,
`contracts/communication-consents.md` §3 (a read-only link check, per-visitor throttling, and a link of a
superseded consent refused) and §9 (the page), and tasks T122–T124 and T126–T128 of PR R and T125 of PR E. The design decisions it required are in research R-32. Its two readings were confirmed by the
**owner on 2026-12-17**:

- **WL-1a — no link lifetime.** The link token does not expire: it is one deterministic seal per
  consent, by design (re-review K1, `contracts/communication-consents.md` §2), and a consent must stay
  withdrawable at any time. "Expired" means only the storefront's 15-minute hand-off cookie between
  following the link and confirming; an expired and a missing hand-off both land on the page.
  *Coordinator ruling of 2026-12-23, awaiting the owner's confirmation*: a
  lapsed or missing hand-off does not make the link dead, so the withdrawal page asks to open the link in
  the e-mail again instead.
- **WL-1b — the target is the account's *E-mail consents* list**, with a *Withdraw* control per
  active consent. The page cannot know which consent the link was for (an unusable token names
  nothing), and the review-request toggle disappears while `product_reviews` is off (FR-080); the
  register's list exists whatever is on or off. A signed-in customer is offered a one-click link to it,
  not forwarded automatically, so the explanation is never skipped. **Granting a consent again stays in
  each purpose module's own surface** — for review requests, the toggle on `/account/reviews` in
  `product_reviews` (FR-062, FR-064) — because only that module can check what a grant needs (for
  reviews: requests offered on the channel); the register's list withdraws and never grants.

### S2a — What "deferred" means — confirmed (made on the owner's behalf; owner informed, no override)

*Deferred* means exactly the orders the code marks `deferred` at placement — today only orders paid
with the `credit_limit` payment method. Bank-transfer and pro-forma orders are not deferred: they
earn the badge when they are paid. The default statement's wording ("deferred payment terms — trade
credit settled by a later invoice") stands. If `orders` later marks more methods `deferred`, the rule
follows without a change here (research R-5).

## Open

None.

## Follow-up issue

Ruled out of v1 (OQ-6) and tracked in **#2678**:

- photos and video in reviews (on `assets_library`);
- helpful / not-helpful votes and sorting by helpfulness;
- product questions and answers (Q&A);
- search sorting and filtering by rating, and a rating facet;
- the Google Merchant Center product-ratings feed (through `product_feeds`, from this feature's
  events).
