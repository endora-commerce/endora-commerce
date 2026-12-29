---
"@endora-commerce/contracts": minor
---

New `checkoutDraftSchema` and `CheckoutDraft`: what a buyer chose at checkout, kept after a refused order so that checkout can reopen as the buyer left it (#3642). It holds the note (at most 4000 characters), the delivery and payment methods, the pickup point and a carrier's `shippingAdapterData`, each with the delivery method it was chosen for, the delivery and billing address ids, whether billing is the same as delivery, the invoice company name and tax ID and a personal account's `companyInvoice` choice, the payer and its billing address, and the names of the chosen methods and payer. With it, `CHECKOUT_DRAFT_TTL_SECONDS` (one hour) and `CHECKOUT_DRAFT_MAX_BYTES` (32 KiB).
