---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': minor
---

**Quote request parties: stored payer and currency, set at create, checked at the share and the first response** (`specs/199-quote-request-parties/`).

`@endora-commerce/contracts`: `QuoteRequestRecord` gains three fields: `payerOrganizationId` (`string | null`, `null` while the payer is still to be picked), `payerFixedAt` (`Date | null`, when the payer was fixed) and `currency` (the document currency).

`@endora-commerce/mod-quote-requests`:

- **Migration** `Migration20261202T082402QuoteRequestsQuoteRequestParties` adds `payer_organization_id`, `payer_fixed_at` and `currency` to `quote_requests`. `currency` is backfilled in one statement from the first line's currency (upper-cased), else the quote's channel's default, else the system-default channel's, else `PLN`. A shared quote an operator already answered gets `payer_fixed_at`. The history check accepts `parties-changed` and `parties-filled`.
- **Organization merge:** the merge reference `QuoteRequest.payerOrganizationId` follows the merged Organization like the branch does. A quote whose branch and payer were both the merged Organization is named and counted once.
- **Create:** every create path stores a payer.
  - The operator's create (`POST /api/v1/admin/quote-requests`) stores the named payer or the preset. A payer that is not a candidate is refused `422 RFQ_PAYER_NOT_CANDIDATE`. A branch with several payer links and no payer named is refused `422 RFQ_PAYER_REQUIRED`.
  - The contact may now be an account of the branch's head office, with or without roll-up. Any other account answers `404` "Customer does not belong to the organization or its head office".
  - `quoteRequestCommandPort.create` validates a named payer the same way. With several links and none named, it creates the draft with an empty payer.
  - The customer's submit, resubmit and both *Clone to quote* routes store the preset, chosen anew on a resubmit, or no payer with several links.
- **Share:** refused `422 RFQ_PAYER_REQUIRED` while the payer is empty, and `422 RFQ_PAYER_NOT_CANDIDATE` (token `stale`) when the payer is no longer a candidate. The contact is judged against the branch and its head office (`no_rollup`). A share fixes the payer.
- **First response:** the operator's first `modify` or `approve` of a shared request whose payer is not fixed runs the same payer check and fixes the payer. Later responses do not check again.
- **Currency:** line writes, the customer list and the admin list read the stored `currency`, not one derived from the lines or the channel. A line in another currency is an internal error.
- **Messages:** the `RFQ_SHARE_CUSTOMER_UNAVAILABLE` sentences (en, pl) now name the contact and no longer say "cannot be shared", since a contact change raises the same code. `RFQ_PARTY_CHANGE_NOT_ALLOWED` token `status` speaks of the quote's parties.
