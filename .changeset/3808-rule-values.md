---
"@endora-commerce/admin-kit": minor
"@endora-commerce/contracts": minor
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-product-feeds": minor
"@endora-commerce/mod-promotions": minor
---

A value typed into a condition of a promotion, a saved promotion rule or a product feed is stored as it was written (#3808). `RuleBuilder` keeps the text until the field is left and says how it was read: a comma and a dot are both the decimal sign, *between* has two fields, and only an operator that takes a list splits, at a semicolon, a new line, or a comma and a space. A stored condition with more values than its operator reads is shown with a warning and is saved after a decision; until then it works as before. An amount left empty, which never matches, is asked for.

`RuleBuilder` takes `onInvalidChange` and `singleValueOps`, `RuleAttributeField` takes `kind`, and `RuleBuilderLabels` takes `valuesListPlaceholder`; all are optional. Writes whose values do not fit their operator are refused with `400 PROMOTION_RULE_VALUES_INVALID` or `400 PRODUCT_FEED_RULE_VALUES_INVALID` (`promotionRuleValueProblem`, `productSelectionRuleValueProblem`); a stored rule sent back unchanged is accepted.
