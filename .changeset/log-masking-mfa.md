---
"@endora-commerce/mod-mfa": patch
---

The federated sign-in's callback route keeps the provider's `code` and the transaction's `state` out of the request log, and its start route the storefront's `binding`, through `config.logMaskedParameters`.
