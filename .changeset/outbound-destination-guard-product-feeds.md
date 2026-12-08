---
'@endora-commerce/mod-product-feeds': patch
---

The taxonomy source and feed delivery address checks classify addresses with the platform's `classifyOutboundAddress` instead of a copy of their own, so they also refuse multicast, reserved and documentation addresses and the NAT64, 6to4 and IPv4-compatible IPv6 forms of a non-public address. The taxonomy source still never consults `OUTBOUND_ALLOWED_CIDRS`.
