---
"@endora-commerce/mod-document-templates": patch
---

The document template editor opens where the page builder's font host is refused by the content policy or does not answer. It imported `@puckeditor/core/puck.css`, which begins with an `@import` from a third-party host: `rsms.me` in 0.23, `cdn.puck.run` in 0.24. When the browser refused it, the whole screen was replaced by "Unable to preload CSS". The editor now imports `@puckeditor/core/no-external.css`, the same rules without that line (#3069).
