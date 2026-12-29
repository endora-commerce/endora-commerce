---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-product-visibility-rules': minor
---

The website-rules page says how many products a rule could not add to its sales channel, most often because
another product has their URL key there. The list names each product, its key and the other product, and links
to where the key is changed. A product the administrator may not see is counted but not named. The page says
when the products were last checked, and "not checked yet" until the first check after the upgrade, which
runs within the hour (#3495).

New in the API: `GET /api/v1/admin/product-visibility/website-rules/attachments/:salesChannelId/left-off`
(`websiteRuleLeftOffQuerySchema`, `websiteRuleLeftOffResponseSchema`; permission `product_visibility:read`), and
`leftOff` (`{ count, checkedAt }` or `null`) on each entry of `websiteRuleAttachments` in the overview.
`Migration20261228T081119ProductVisibilityRulesWebsiteRuleLeftOffs` adds the table `website_rule_left_offs` and
the column `website_rule_attachments.left_offs_checked_at`; neither is filled by the upgrade.
