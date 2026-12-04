---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: detail replies, the quote PDF and the History** (`specs/199-quote-request-parties/`, T034 – T036).

`@endora-commerce/contracts` (additive):

- `quoteRequestPartyPayerKindSchema` (`linked`, `root`, `self`, `stored`) types `quoteRequestPartiesSchema.payer.kind`. `stored` is a payer kept on the quote that is no longer a candidate of its branch (a fixed payer whose link was revoked, or an open one the operator has to re-pick).
- `quoteRequestDocumentDataSchema` gains `payer` (`organizationName`, `taxId`, `address`, `sameAsBuyer`; `null` = nothing to print, the default).
- `quoteRequestHistoryEntrySchema` gains optional `parties` (`quoteRequestHistoryPartyChangeSchema`: `party`, `before`, `after`, each `{ id, name }` or `null`).

`@endora-commerce/mod-quote-requests`:

- The admin and customer detail replies carry `currency` and `parties`: branch, contact (role and status; a deleted account stays named, `inactive`), payer (kind and address) and `payerFixedAt`. The admin reply also carries `payerChangeable`. A customer reads the payer only once it is fixed.
- The quote PDF prints in the quote's stored currency and prints the payer first in the parties block (new `QuoteParties` fields `showPayer` and `payerHeading`), once when it is the branch, and not at all on a shared request whose payer is still open. An operator's draft preview prints it.
- The admin History names, for each party change, the party it replaced and the one it set. A previous branch the operator does not reach is given by id with `name: null`; payers and the quote's current branch are always named.
