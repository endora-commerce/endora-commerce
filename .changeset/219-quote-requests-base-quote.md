---
"@endora-commerce/mod-quote-requests": minor
---

An operator creates a quote based on another one. `GET /api/v1/admin/quote-requests/:id/derivation-draft`
answers the prefill (parties, channel, header note, custom fields, groups, lines with their agreed price,
separators; never the customer's proposed prices or the validity); `POST /api/v1/admin/quote-requests`
accepts `baseQuoteRequestId`, `baseQuoteOnShare` and `items[].baseLineId`, also through
`quoteRequestCommandPort.create`. *Submit again* now records its source as the base.

Migration `Migration20261216T084045QuoteRequestsBaseQuoteChain` adds `base_quote_request_id`,
`base_quote_on_share` and `superseded_at` to `quote_requests`, widens the status and event type checks
(re-added `not valid`) and links earlier *Submit again* requests to their source. It sets a three-second
lock timeout: stop every API and worker process of the previous release before running it, and run it again
after a timeout.

Replies name the base and derived quotes a reader may open; for one they may not, the admin reply says only
that one exists (`baseQuoteOutOfReach`, `derivedQuotesOutOfReach`), and the ids `sourceRfqId`, `newRfqId`,
`baseRfqId` and `supersededByRfqId` are left out of event payloads. A quote with a base, or with derived
quotes, keeps its buyer Organization (`409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED`). The admin create and quote
screens offer the action, the prefill, the panel of related quotes and the history links, in English and
Polish.

With `quote_requests.visibility` set to `own`, a related quote the setting hides from an administrator
without `rfqs:see_all` reads exactly like one out of their reach: not named in the panel, the history or
the share confirmation; a share never closes it, and the base-quote choice, the derivation draft and a
create based on it answer the unknown quote's `404`.
