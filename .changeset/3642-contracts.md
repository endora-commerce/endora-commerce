---
"@endora-commerce/contracts": minor
---

New `checkoutDraftSchema` and `CheckoutDraft`: what a buyer chose at checkout (the note, at most 4000 characters, the delivery and payment methods, the pickup point with the delivery method it was chosen for, and the methods' names), kept after a refused order so that checkout can reopen as the buyer left it (#3642). With it, `CHECKOUT_DRAFT_TTL_SECONDS` (one hour) and `CHECKOUT_DRAFT_MAX_BYTES` (32 KiB).
