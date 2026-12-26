---
---

The storefront writes every date in the time zone of its sales channel (`ServerContext.timeZone`), through `lib/i18n/moment.ts`, so a page, an e-mail and a PDF name the same day (issue #2991). The storefront publishes no package.
