---
'@endora-commerce/mod-product-visibility-rules': patch
---

`@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the website rule's admissions ledger records the product's effective channel status at admission (`website_rule_admissions.admitted_channel_status`, migration `Migration20261130T111117ProductVisibilityRulesAdmittedChannelStatus`). The first channel-status write after admission is exempt from the reactivation hook only while it starts from that status, so a bulk channel status change in between (not hooked) no longer hands the product editor's next change to active the exemption: it evicts the product and the rule re-admits it. Rows admitted before this release read `null` and are never exempt.
