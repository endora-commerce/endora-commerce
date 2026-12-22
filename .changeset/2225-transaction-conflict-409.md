---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-i18n": patch
---

Postgres deadlock (`40P01`) and serialization failure (`40001`) map to a
retryable `409 TRANSACTION_CONFLICT` at the HTTP error boundary, with EN/PL
sentences, logged once at `warn` instead of as an unhandled error. Lock order
stays the primary fix; the Command Bus does not retry.
