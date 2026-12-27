# @endora-commerce/mod-product-reviews

## 0.117.0

### Minor Changes

- 537f401: The storefront's category pages and filter landing pages show each product's average rating and number of reviews, as the catalogue and the search results do, while `product_reviews` is on and **Average on product lists** is not switched off. A page reads the averages of all its products in one request, waits for them for at most half a second and is served without them when they cannot be read. With the module off nothing is asked.
- 09e352b: `product_reviews` (still **off** by default):

  - A customer who empties the public name of a review gets a review without one; before, the empty name was refused with a validation error.
  - The storefront gets **My reviews** in the customer account (`/account/reviews`), present only while the module is: the customer's reviews with their status, the reason of a rejected one and the shop's reply, with edit and delete. A session opened on the customer's behalf only reads them.

- d74640a: `product_reviews` gets its admin screens (the module stays **off** by default, and still has no storefront page):

  - **Reviews** (`/product-reviews`) and **Reported reviews** (`/product-reviews/reported`) in the _Catalog_ section of the sidebar, each with a command-palette action (`open-product-reviews`, `open-reported-product-reviews`), all on `product_reviews:read`. The queue opens on _Pending_, oldest first, with the age of the oldest waiting review, and offers no rating filter or rating sort there; the other tabs offer both, and both bulk decisions are withheld while either is active. The Reported page lists every status with an open report, most reported first.
  - A side panel per review with its facts, the purchase verification (a link to the verifying order only when the API answers it; a review without a confirmed purchase shows _Not confirmed_, or _No longer confirmed_ when it lost the mark, and the date of the last check, nothing else), the reports counted by reason, the internal note, and — with `product_reviews:moderate` — approve, reject, answer, redact (confirmed, rating never editable), dismiss reports and delete.
  - Bulk approve and reject of the selected rows of a page, each sent with the version the list loaded; a review that failed shows why on its row, and a version conflict reloads the list. A single action that meets a version conflict says the review changed and reads it again.
  - A **Reviews** tab on the product editor (ratings per channel, the rejected ones beside the approved, then the product's reviews) and on the customer detail (the reviews that account wrote), contributed through the record-tab zones and gated on `product_reviews:read`. Every action in them is immediate.
  - The bell's notification about a review waiting now links to `/product-reviews`.
  - `customerName` in the admin API is answered only to an administrator who also holds `customers:read`; otherwise it is `null`. The panel links to the customer, the product and the order only for an administrator who holds that screen's permission. The module now depends on `admin_roles`, which answers it.
  - After a decision a review that left the list closes the panel and focus goes to the next row; an answer not saved yet keeps the panel open and closing it asks first.

  Every screen, tab and palette action is absent while the module is off on either axis.

- 9192f49: While `product_reviews` is on, the import/export centre offers **Product reviews** (`GET /api/v1/admin/export/product-reviews.csv`, `POST /api/v1/admin/import/product-reviews`, up to 20,000 rows and 10 MiB).

  - The import is checked first and applied second. A refused row is reported with its number and reason and does not stop the others. A review with the same `source` and `external_id` is never imported twice.
  - An imported `approved` review is shown at once, without the check for links and words that hold a review. Import reviews nobody has moderated as `pending`.
  - An imported review keeps its date, has no customer account and is shown as _Verified purchase (previous shop)_ or _Imported, not verified_.
  - The export needs `product_reviews:read`; the import needs the new permission `product_reviews:import`, which only a role with every permission holds after the upgrade. An administrator limited to some products is refused both, and one limited to some organizations is refused the import with `403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY`.
  - `product_reviews` publishes the port `productReviewImportPort`. Each batch of 500 rows is one audited Command `product_review.import`, whose entry holds counts only.

- 71cb327: `product_reviews` lets administrators moderate reviews through the admin API (still **off** by default, and still without an admin screen or a storefront page):

  - Two permissions: `product_reviews:read` (list, detail, summaries) and `product_reviews:moderate` (approve, reject with a reason code, bulk approve or reject of up to 200 chosen reviews, redact, set or remove the shop's reply, dismiss reports, delete). Every write is one audited Command that takes a row lock and checks the review's version, in a bulk request too; audit state holds field names and codes, never a text, a name or the replaced text of a redaction.
  - An administrator limited to chosen organisations reaches only their customers' reviews, and a product hidden from the administrator hides its reviews. The verifying order is answered only to an administrator who can read that order.
  - A review that starts waiting notifies administrators in the bell, at most once per review per day, while the platform-wide `product_reviews.notify_pending` setting is on and `admin_notifications` is present.
  - Every review change, and a change of a channel setting the public answers depend on, revalidates the storefront; the daily maintenance revalidates everything when those settings changed while nothing heard it. An author's edit of a published review now revalidates too.
  - The author's write routes are bounded at 60 requests per account an hour in each API process, refused ones included (`429 RATE_LIMITED`). An anonymous public read is cacheable for a minute, varied by channel, host, language and credentials; an identified reader's answer is `private, no-store`.
  - An account without a name is proposed no display name, instead of a fixed word.

  The admin routes answer `503 MODULE_DISABLED` while the module is off.

- 78b7002: New module `@endora-commerce/mod-product-reviews` (module id `product_reviews`, **off** by default): customers' ratings and reviews of products (`specs/215-product-reviews/`). This release ships its foundation and nothing a shopper or an operator can see: no route, screen, permission or palette action.

  - Four tables of its own, created by `module:install product_reviews`: the reviews, the abuse reports about them, the rating summaries per product, sales channel and language, and the log the author's rate limit reads. No foreign key leaves the module.
  - Rating summaries are recounted from the approved reviews inside the writing transaction, never adjusted, and a daily job repairs one that drifted.
  - The reviews of an anonymised customer account lose the name, the attribution and the order; the rating, the text and the verification marker stay (`product_review.erase_personal_data`, a declared erasure). Accounts anonymised while the module was off are caught up by the daily job.
  - The same job deletes resolved reports after 180 days, clears a rejected review's internal note after 365 days and empties the rate-limit log after 24 hours. It runs on the queue `product-reviews-maintenance`.
  - In an Organization merge the reviews and reports move to the surviving organization (`product_review.merge_reassign`).

  To add it to an instance, install the package and run `module:install product_reviews`.

- 3c5e127: `product_reviews` (still **off** by default): while the module is on, the storefront's product page shows the product's reviews — the average, the distribution, how the shop checks reviews, a page of reviews with their verification markers — with a form for a new review and a report form. The page's `Product` structured data carries the rating it shows, and the catalogue and search lists show each product's average. The page never waits for its reviews: they are streamed after it, and a slow or failed read costs only their own section.
- 2aa4f4e: `product_reviews` (still **off** by default, and still without a storefront page):

  - Signed-in customers can report a published review: `POST /api/v1/product-reviews/:id/reports` with a reason (`spam`, `offensive`, `off_topic`, `personal_data`, `other`) answers `204`. One report per customer and review; a repeat answers `204` and writes nothing. A review the customer cannot see on the request channel answers `404 PRODUCT_REVIEW_NOT_FOUND`, the author `422 PRODUCT_REVIEW_OWN_REVIEW`, a session opened on the customer's behalf `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`. A report hides nothing; it raises the review's open report count, and the review screens never show who reported (the audit log records the acting customer, as for every customer write). An account can send 60 reports an hour. Eligibility now answers `canReport: true` for a signed-in customer on a channel that offers reviews.
  - New per-channel setting `product_reviews.verification_statement`: the shop's own review verification statement, a JSON object of language code → text of up to 1,000 characters, checked when saved. The public product read answers it as `verificationStatement` for the page language (exact language first, then the main language), or `null` to show the built-in statement. A stored value that is not this shape reads as no statement and is logged. A change of it drops the storefront's cached reviews.

- e559439: `product_reviews` (still **off** by default) can ask customers by e-mail to review what they ordered. The setting _Ask for reviews by e-mail_ (`product_reviews.requests_enabled`) is **off** on every sales channel, and an e-mail goes only to a customer who agreed to it beforehand, on the same channel.

  - A signed-in customer agrees with an optional, unticked box at the checkout or in **My reviews**, and withdraws there, on the _E-mail consents_ page or with the link in each e-mail. The consent is stored in the register of `customer_accounts`; giving one from a session opened on the customer's behalf is refused.
  - When an order reaches `product_reviews.request_trigger_status` (`completed`), one request is scheduled for `product_reviews.request_delay_days` (7) days later. Just before sending, the consent, the settings, the order, the products (only those whose purchase would count as verified) and the account are checked again; an order that is not paid by then, such as one paid on delivery and not marked as paid, gets no request, also when it is paid later; a request more than 14 days overdue is closed. The sweep runs every 15 minutes on the queue `product-reviews-requests`.
  - The e-mail is the new transactional e-mail `product_review_request` (English and Polish), editable per channel and language.
  - New routes: `GET`, `POST` and `DELETE /api/v1/me/product-reviews/request-consent`.
  - A review request is deleted 180 days after it was sent or closed and with the customer's anonymisation, and moves with its organization in a merge.

  Writing, editing and deleting a review now share one limit of 60 requests an hour per account in each API process. Before, each of the three routes had its own 60.

  **Upgrade note.** The migration creates one empty table, `product_review_requests`. Before switching the requests on, state the sender's legal name and the privacy policy address of each channel in **Settings → E-mail consents**; without both nobody is asked and nothing is sent, and the settings screen says so beside the switch. The e-mail's links need the storefront's address, `sales_channels.storefront_url` or `STOREFRONT_BASE_URL`; without one the requests wait, as they do while the e-mail is deactivated or no mail server is configured. With `MAIL_DRIVER=console` a request is written to the log and closed as `logged`, not as sent. `product_reviews.request_delay_days` takes whole numbers from 0 to 90 and refuses others. A storefront of your own shows no box until you copy the field and its call after the placement.

- 5cbe075: `product_reviews` keeps the _Verified purchase_ marker in step with the order behind it (the module is still **off** by default):

  - When an order is cancelled, paid, refunded or its payment fails, or a return or complaint is settled, the module's worker checks the reviews that order concerns, usually within a minute. The marker is removed, moved to another qualifying order of the customer, granted, or, after a settled complaint, restored for the order that had earned it. The review's status never changes.
  - The daily maintenance checks the same for events that were missed: up to 5,000 marked reviews not checked for 30 days and up to 5,000 unmarked ones written in the last 90 days.
  - While `returns` is absent a check grants nothing and removes the marker only for a cancelled or unpaid order, or an account that is deleted or blocked.
  - Each change is one audited Command, `product_review.reverify`, and emits `product_review.verification_changed.v1`. Nothing about the order appears in the event, the audit entry, a log or a storefront answer.
  - A migration lets a storefront review without the marker keep the id of the order that had earned it. The id is never shown; an edit replaces it and the erasure of the account clears it.
  - The erasure of an account now takes the lock its author's writes take, so a check running at the same time cannot leave an order's id behind.

- 1b36f88: `product_reviews` serves its storefront API (still **off** by default, and still without an admin screen or a storefront page):

  - Anyone: `GET /api/v1/product-reviews/products/:productId` (a product's approved reviews with their counts, on the request channel's pool and language rule) and `GET /api/v1/product-reviews/summaries?productIds=` (count and average for product lists). An unavailable product answers as an unknown one, and no answer names an account or organisation.
  - Signed-in customer: eligibility, `POST /api/v1/product-reviews`, and `GET`/`PATCH`/`DELETE /api/v1/me/product-reviews[/:id]`. One review per product across channels; 30 writes per account in 24 hours, submits, edits and deletes together, held under concurrency by a per-account lock; a _Verified purchase_ marker from the author's paid or deferred-payment orders, not cancelled, refunded or fully returned (a complaint settled with money, in part or in full, keeps it, whichever way the money went back), re-checked at every edit. Reads `returns` when it is present and degrades without it.
  - A session an administrator opened on a customer's behalf reads reviews but cannot write, edit or delete one: `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`.
  - New per-channel settings: `channel_enabled`, `submission_policy`, `moderation_mode` (default: every review waits for the shop), `channel_pool`, `language_display`, `page_size`, `listing_stars`, and the platform-wide `blocked_terms`. A link or a blocked term holds a review for the shop; the rating decides nothing.
  - The internal note the retention job clears on an old rejected review now moves the review's `version`, so a stale edit cannot write it back.

  Every route answers `503 MODULE_DISABLED` while the module is off.

### Patch Changes

- 141f999: A migration adds the constraint `product_review_reports_organization_attribution_chk`: an abuse report that names a customer account must name an organization. Both columns already refuse an empty value, so no existing row is affected.
- 9192f49: Review requests: while no e-mail can be sent, a run stops at the first due request instead of reading the order and the consent of every one. Without the `returns` module, the request of an order refunded in full is closed instead of asking for a review of everything in it.
- 1c49c90: Reviews per page now accepts only whole numbers from 1 to 50. Invalid values can no longer be saved and silently adjusted on the storefront.
- a6bc077: The order status that asks for a review is chosen from the shop's order statuses in the settings, instead of typed as a code: a mistyped code was saved without a warning and no request was ever sent. A saved code that no status has stays, shown as _Unknown status_ with what follows from it, until another status is chosen. `orders` contributes the list to `settings.setting.input` for any `string` setting declared with `referenceSource: 'orders.status'`, for administrators with `orders:read`.
- Updated dependencies [52ff837]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [334a426]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [f4367cd]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [3aa2bd8]
- Updated dependencies [8221ec4]
- Updated dependencies [32a4c01]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/email-components@0.117.0
