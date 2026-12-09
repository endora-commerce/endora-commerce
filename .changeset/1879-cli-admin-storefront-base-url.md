---
"@endora-commerce/cli": patch
---

`STOREFRONT_DOMAIN` now also feeds the admin image build as `VITE_STOREFRONT_BASE_URL`, so deployed admin storefront links and e-mail preview use the shop origin instead of falling back to `http://localhost:3000`.
