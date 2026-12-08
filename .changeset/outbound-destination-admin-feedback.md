---
'@endora-commerce/mod-admin-feedback': minor
---

The feedback relay address (`admin_feedback.relay_url`) must be a public address: a save of one that is or resolves to an internal address answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` naming the setting, and feedback is sent through the platform's guarded request, which checks the address again as it connects. A refused relay answers `502 ADMIN_FEEDBACK_DELIVERY_FAILED` and is logged with the reason `destination_not_allowed` and no address. `OUTBOUND_ALLOWED_CIDRS` lists the internal networks a deployment may send to.
