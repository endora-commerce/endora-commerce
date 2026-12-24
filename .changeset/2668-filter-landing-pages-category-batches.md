---
'@endora-commerce/mod-filter-landing-pages': minor
---

A category import or another write that changes many categories at once announces `filter_landing_pages.changed.v1` once for all the landing pages it affects, for one read of the category tree, instead of once per category. A change reads again whether landing pages list a product only for the categories it names, not for the whole sales channel. A process started with the module switched off listens for other processes' changes as soon as the module is switched on.
