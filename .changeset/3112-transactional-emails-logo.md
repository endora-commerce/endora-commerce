---
"@endora-commerce/mod-transactional-emails": minor
---

E-mails show the logo chosen from the asset library on every installation. On an instance made with `endora new instance` it was missing, because only this repository's own composition told the module how to address it. A composition that contributes `transactionalEmailAssetUrl` keeps its own addresses (#3112).
