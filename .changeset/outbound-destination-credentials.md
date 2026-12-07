---
'@endora-commerce/mod-credentials': minor
---

A credential's endpoint field — a `url` field such as an LLM Base URL, or a text endpoint such as an SMTP host — must be a public address when a write sets or changes it: one that is or resolves to an internal address answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` with `details.field` the field's key. A name that does not resolve yet is accepted, and an endpoint a configuration already stores is not judged again on a write that keeps it. `OUTBOUND_ALLOWED_CIDRS` lists the internal networks a deployment may reach.
