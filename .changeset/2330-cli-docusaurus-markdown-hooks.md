---
"@endora-commerce/cli": patch
---

The `docs/docusaurus.config.js` that `endora new instance` writes sets `onBrokenMarkdownLinks` under `markdown.hooks` instead of at the top level, where Docusaurus 3.9+ deprecates it and prints a warning on every documentation build. The value (`'warn'`) is unchanged.
