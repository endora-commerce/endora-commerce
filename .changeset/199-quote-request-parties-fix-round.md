---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/contracts': patch
---

**Quote request parties: review fixes** (`specs/199-quote-request-parties/`, fix round after Phase 7).

- Every contact check (create, share, `change_parties`, preparing the customer's basket) reads the contact under the system scope through one rule, so a representative reaching only the branch is judged like any other operator. The basket is refused, writing nothing, for a contact who is not a member of the branch, whatever the reason.
- The branch search lists the matched Organizations first, each with its root, then the rest of their trees; `limit` applies after that order. A soft-deleted root no longer makes a child the head office. At most 10 trees and 500 nodes are read per search.
- The party candidates list every live branch account and only the eligible head-office accounts. With `quoteRequestId`, the quote's current contact is always listed while it is still a member, and named in the new `currentContact` field with its status (`AdminQuoteRequestPartyCandidatesResponse.currentContact`).
- `QuoteRequestParties.contact.role` is `null` for a contact who left the branch and the head office.
- A branch change is refused `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` while the quote's assignee does not reach the new branch.
- A `change_parties` body that changes nothing writes no audit entry.
- Converting or preparing the basket of a quote that is not approved answers `409 RFQ_NOT_QUOTED` first, before any contact refusal; the basket sentence (en, pl) is neutral.
- A quote's amount (`quoteRequestReadPort.amountOf`, `amountsOf`, the quote desk list) carries the quote's stored currency.
