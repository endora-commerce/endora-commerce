---
'@endora-commerce/mod-seo': patch
---

Issue #2687 — the meta-tag resolver now reads a category's or CMS page's SEO override at the request language. Those overrides are always stored at a language (the editor's language row; naming none is `en-US`), and since feature 174 the resolver walked only a row with neither a sales channel nor a language for them, so every one was skipped: `GET /api/v1/admin/seo/meta/:entityType/:entityId` showed the saved row under `override` beside a `resolved` value and `sources` taken from the derived rule.

The walk for a category or CMS page is now: the row at the request language (matched case-insensitively), then a row with neither half, then the derived rule. There is still no cross-language fallback: a language without a row resolves to the derived rule, never to another language's override. Product resolution is unchanged.

**Notable fix — behaviour change on upgrade.** Category and CMS page overrides that operators already saved, and that were silently ignored, take effect: the admin editor's resolved values and `sources` now show them. Review the overrides saved since feature 174 if any were entered as an experiment.
