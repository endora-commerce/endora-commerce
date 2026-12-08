---
'@endora-commerce/mod-webhooks': minor
---

A webhook's target URL must be a public address. Creating a webhook, or changing its URL, to an address that is or resolves to a loopback, private, link-local or otherwise internal address answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` with `details.field` `url`; a name that does not resolve yet is accepted, and a URL a webhook already carries is not judged again on an edit that keeps it. Every delivery goes through the platform's guarded request: the address is checked again before anything is sent and the connection goes to the checked address. A refused delivery is recorded as `dead_lettered` with `lastError` `destination not allowed` and is not retried. A redirect answered to a delivery is no longer followed; it counts as a failed attempt. `OUTBOUND_ALLOWED_CIDRS` lists the internal networks a deployment may deliver to.
