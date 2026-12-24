---
"@endora-commerce/cli": patch
---

The content policy in the generated `deploy/Dockerfile.admin` no longer names `https://rsms.me` in `style-src` and `font-src`: no screen of the panel loads from it any more (#3069).
