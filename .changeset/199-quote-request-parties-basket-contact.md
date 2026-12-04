---
'@endora-commerce/mod-quote-requests': minor
---

**Quote request parties: a basket needs a branch user** (`specs/199-quote-request-parties/`, FR-009b fallback B).

`POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` refuses `409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact_basket`, when the quote's contact is not a member of the quote's branch: a head-office account, an account that has left the branch, or a deleted one. Nothing is prepared. An integration that calls this route for such a quote now gets the `409` and must change the contact first (`PATCH /api/v1/admin/quote-requests/:id/parties`). The new sentence (en, pl) tells the operator to change the contact to a branch account first, or to let the branch order itself.
