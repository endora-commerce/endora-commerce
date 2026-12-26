---
'@endora-commerce/mod-returns': patch
---

The e-mails to a guest about a complaint have a button to the complaint form or to the page of the case, in English and Polish; the address was plain text, which some mail programs do not turn into a link. The plain text part keeps the bare address. The template `return_guest_verification` takes a new variable, `accountSignInUrl`, the sign-in page when the address belongs to a customer account and empty otherwise. A text an operator saved for these e-mails is not changed: add a button to it with `{{var trackingUrl}}`, or `{{var verifyUrl}}` in the verification, as its address.
