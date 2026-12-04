---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-related-payers': patch
---

**Quote request parties: the one-time payer fill and the documentation** (`specs/199-quote-request-parties/`, T041 – T042, FR-013).

`@endora-commerce/mod-quote-requests`: the operator command `pnpm run cli quote_requests parties-fill [--apply]`. Without `--apply` it lists each quote with an empty payer and the payer it would get, and writes nothing. With `--apply` it sets the branch's preset through the new Command `quote_request.fill_parties` (system actor, one `parties-filled` History entry, no notification); a branch with several payer links stays empty. Each quote left empty is listed with its reason (several payer links, the branch no longer exists, a payer was set meanwhile). A quote that fails is listed with its id and error code, the others are still filled, and the command exits `1`. A second run changes nothing. The module page gains *Parties: branch, contact and payer*, and *What the PDF prints* names the payer.

`@endora-commerce/mod-related-payers`: the module page documents `relatedPayerLinkReadPort`.
