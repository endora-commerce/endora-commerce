---
"@endora-commerce/contracts": minor
---

**Breaking.** `CustomerAccountReadPort` gains the required method `findVerifiedByEmails(emails)`, which answers the live accounts that have verified the given addresses. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change. New event `customer_account.email_verified.v1` (`CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT`) with ids only. The customer's newsletter status says whether the customer can manage the subscription (`canManage`) and whether the newsletter still goes to an address the account used before (`earlierAddress`) or to the current one that is not verified (`unverifiedAddress`); the unsubscribe request takes `earlierAddress` to end the former. New schema `publicUnsubscribeResponseSchema`: `ok: false` says that an unsubscribe link is no longer valid. New schema `customerNewsletterSubscriptionsSchema`.
