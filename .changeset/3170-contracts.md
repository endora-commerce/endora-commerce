---
"@endora-commerce/contracts": minor
---

New event `customer_account.email_verified.v1` (`CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT`) with ids only, and a new `CustomerAccountReadPort` method `findVerifiedByEmails`. The customer's newsletter status says whether the customer can manage the subscription (`canManage`) and whether the newsletter still goes to an address the account used before (`earlierAddress`); the unsubscribe request takes `earlierAddress` to end the latter. New schema `customerNewsletterSubscriptionsSchema`.
