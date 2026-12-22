---
---

The storefront conformance and performance stacks (`scripts/lib/storefront-stack.sh`) build with a 2048 MB heap cap instead of 1024, which the current storefront's type-checking step outgrew, and boot the standalone server on `0.0.0.0` like the storefront image, so language-prefixed pages answer 200 instead of a 307 to themselves. No published package changes.
