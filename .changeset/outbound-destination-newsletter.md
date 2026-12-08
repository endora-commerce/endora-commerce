---
'@endora-commerce/mod-newsletter': patch
---

The newsletter's SMTP transport resolves the credential's host before each connection, refuses it unless every address is public or listed in `OUTBOUND_ALLOWED_CIDRS`, and connects to the checked address, keeping the name for TLS. Verifying a refused host answers *destination not allowed*.
