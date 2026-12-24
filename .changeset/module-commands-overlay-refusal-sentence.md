---
'@endora-commerce/platform': patch
---

`module:status` and the other `module:*` commands of an instance print the refusal of a malformed overlay migration as one message and exit 1, as the API and `migrate` do. They used to print the error with its stack trace.
