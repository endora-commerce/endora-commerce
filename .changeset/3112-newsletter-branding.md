---
"@endora-commerce/mod-newsletter": minor
---

Newsletter e-mails carry the shop's e-mail logo and accent colour on every installation. An instance made with `endora new instance` sent them without the logo and in the default colour, because only this repository's own composition handed the module the branding. The module now depends on `transactional_emails`. A composition that contributes `newsletterEmailBranding` keeps its own branding (#3112).
