---
'@endora-commerce/mod-google-analytics': minor
---

The server-side endpoint (`google_analytics.server_side_endpoint`) must be a public address: a save of one that is or resolves to an internal address answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` naming the setting, and server-side delivery sends through the platform's guarded request, which checks the address again as it connects. An event whose destination is refused is dropped, not retried. `OUTBOUND_ALLOWED_CIDRS` lists the internal networks a deployment may send to.
