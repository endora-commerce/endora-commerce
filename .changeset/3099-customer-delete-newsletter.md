---
"@endora-commerce/admin-kit": minor
"@endora-commerce/contracts": minor
"@endora-commerce/mod-customers": minor
"@endora-commerce/mod-newsletter": minor
---

The dialog that deletes a customer asks whether the newsletter should stop too. The question appears when the Newsletter module is on, the account owns an active or pending subscription, and the operator holds `newsletter:read` and `newsletter:write`; it is preselected. The unsubscribe is the ordinary one: audited, the consent records are kept, and no e-mail is sent. If the account is deleted and the unsubscribe fails, the dialog says so and offers to try again. Restoring the account does not subscribe the customer again.

- A new admin zone, `customer.delete.choices`, lets any module ask such a question. It hands a contribution `{ customerId, saveSession }`, the dialog's own save session: a staged choice is written after the deletion, and not at all when the deletion is refused.
- `AdminZone` takes an optional `onSettled`, called once every visible contribution has rendered or failed, with the modules that failed. The dialog waits for it, so confirming early never skips a question.
- `GET /api/v1/admin/newsletter/subscribers` and its export take `customerAccountId`, the subscriptions that account owns.
- `DELETE /api/v1/admin/customers/:id` is unchanged: a call to it changes no subscription.
