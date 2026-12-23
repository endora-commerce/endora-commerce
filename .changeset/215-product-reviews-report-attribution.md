---
"@endora-commerce/mod-product-reviews": patch
---

A migration adds the constraint `product_review_reports_organization_attribution_chk`: an abuse report that names a customer account must name an organization. Both columns already refuse an empty value, so no existing row is affected.
