---
"@endora-commerce/contracts": minor
---

The answer to a customer sign-in (password, second step, required set-up, Google or Microsoft) names the guest basket's merge as `basketMerge`, with the same `outcome` and `destinationCartId`. `cartMerge` is deprecated and no longer filled in: the federated exchange answers it as `null`, the other routes leave it out. An API client that reads `cartMerge` has to read `basketMerge` (ruling D-307, #3096). New: `CustomerSignInStep` and `CustomerSignInStepRegistryPort`, with which a module adds what it does when a customer has signed in.
