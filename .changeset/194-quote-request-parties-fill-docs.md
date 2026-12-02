---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-related-payers': patch
---

**Quote request parties: the one-time payer fill and the documentation** (`specs/194-quote-request-parties/`, T041 – T042, FR-013).

`@endora-commerce/mod-quote-requests`: the operator command `pnpm run cli quote_requests parties-fill [--apply]`. Without `--apply` it lists each quote with an empty payer and the payer it would get, and writes nothing. With `--apply` it sets the branch's preset through the new Command `quote_request.fill_parties` (system actor, one `parties-filled` History entry, no notification); a branch with several payer links stays empty. A second run changes nothing. The module page gains *Parties: branch, contact and payer*, and *What the PDF prints* names the payer.

`@endora-commerce/mod-related-payers`: the module page documents `relatedPayerLinkReadPort`.
