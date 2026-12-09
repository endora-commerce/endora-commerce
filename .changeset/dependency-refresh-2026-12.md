---
"@endora-commerce/platform": patch
"@endora-commerce/cms-components": patch
"@endora-commerce/page-builder-core": patch
---

Dependency updates. Runtime ranges a consumer installs:

- `@endora-commerce/platform`: `@fastify/type-provider-zod` `^1.0.3` → `^1.0.4`.
- `@endora-commerce/cms-components`: `lucide-react` `^1.82.0` → `^1.87.0`.
- `@endora-commerce/page-builder-core`: bundled `postcss` `^8.5.33` → `^8.5.34`.

Development-only ranges, with nothing a consumer installs changing: `@types/node` `^22.9.0` → `^22.20.7` across the workspace; `lucide-react` `^1.82.0` → `^1.87.0` and `@fastify/type-provider-zod` `^1.0.3` → `^1.0.4` in the module packages' devDependencies; `tailwind-merge` `^3.7.1` → `^3.7.3` in `@endora-commerce/admin-kit`; `nodemailer` `^10.6.1` → `^10.6.3` in `@endora-commerce/mod-email` and `@endora-commerce/mod-newsletter`; `sharp` `^0.35.2` → `^0.35.6` in `@endora-commerce/mod-pwa`; `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` `^3.1178.0` → `^3.1184.0` in `@endora-commerce/mod-assets-library`. No exported symbol changes.
