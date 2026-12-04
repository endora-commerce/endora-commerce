---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: follow-up fixes to the branch search, the payer preset and the create screen** (`specs/199-quote-request-parties/`, follow-up to #2291).

- `GET /api/v1/admin/quote-requests/branch-search` no longer drops a direct match. An Organization matched by tax ID or name is listed from its own record, ahead of the 500-node cap, and the trees fill only what is left of the cap. Before, an exact branch tax ID in a head office with more than 500 branches could return nothing.
- The same search resolves the operator's reach once per search, through the request's tenant scope (`orgScopeTest`), instead of one `canSeeOrganization` query per node: a sales representative's keystroke costs a constant number of reach queries, not up to 500. The reach rule is unchanged.
- A quote request created on no sales channel, or on one that no longer exists, takes the system-default channel's currency, and `PLN` only when there is no system-default channel either. This is the fallback the parties migration backfills `quote_requests.currency` with; the create used to fall straight back to `PLN`.
- The payer preset counts payers, not links: two links from a branch to the same payer preset that payer, where they used to preset nothing.
- The quote detail no longer offers *Prepare the customer's basket* when the quote's contact is not an account of its branch (a head-office contact, or one who left the tree); the backend refused that click with `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` (`head_office_contact_basket`). The storefront already hid it.
- After the create answers `RFQ_PAYER_NOT_CANDIDATE`, the create screen reads the payer candidates again, so the operator picks from the current list. A payer the new answer drops is reset, and the screen says so.
