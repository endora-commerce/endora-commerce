---
'@endora-commerce/mod-product-feeds': minor
---

A feed delivery reaches only a public address, or one the deployment lists in `OUTBOUND_ALLOWED_CIDRS`. Saving an HTTP request URL whose host resolves to an internal address, or an FTP or SFTP host that is or resolves to one, answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` with `details.field` `requestUrl` or `host`; the shape checks of the request URL still answer `400 VALIDATION_FAILED`, and a literal internal address in it is refused there unless allow-listed. At delivery time the FTP and SFTP adapters resolve the host once, refuse before connecting, and connect to the checked address (FTP keeps the name for TLS; its passive data connections go to the same address); the HTTP adapter sends through the platform's guarded request, which connects to exactly the address it checked. A refusal fails the attempt as `target_refused` with the message *The destination is not allowed.*, which is not retried and names no resolved address.
