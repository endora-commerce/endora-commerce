---
"@endora-commerce/mod-newsletter": minor
---

A subscriber belongs to the customer account that has verified its address, whichever way it signed up. It is linked at the signup, when the customer verifies the address, or by the daily maintenance check. Under double opt-in the consents, tags and custom fields of a form's signup are recorded when its link is followed. A customer manages the subscription on the account page after verifying the address, and can end one that still goes to an address the account used before. The dialog that deletes a customer also asks, not preselected, about a subscription that has only the customer's address, through the new `GET /api/v1/admin/newsletter/accounts/:customerAccountId/subscriptions`.

The confirmation, unsubscribe and tracking links in newsletter e-mails also work in the browser of a customer who is signed in with an account that does not own the subscriber.
