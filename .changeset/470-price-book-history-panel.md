---
'@endora-commerce/mod-price-lists': minor
---

A price book's page has a Price history tab (`/price-lists/:id?tab=history`), and the header's history link opens it instead of the audit log. It lists the book's price changes newest first, a page at a time: who made each one and when, what it did, the settings it changed before and after (name, priority, who the prices are for with organizations outside the reader's reach counted, not named), and, on request, its price lines named as the price grid names them, with "Deleted product" and similar for anything gone from the catalogue. `&product=<id>` shows one product's own and its variants' price changes. An empty history, and the end of a whole one, say that prices are recorded from release 0.111.0 on and a book's settings from 0.112.0. In the product editor, each currency's base prices link to that product's price history in the base price book. Status, channel and activation changes stay in the audit log (issue #470, stage 4).
