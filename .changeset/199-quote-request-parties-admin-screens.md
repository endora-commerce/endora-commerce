---
'@endora-commerce/mod-quote-requests': minor
---

**Quote request parties: the admin screens** (`specs/199-quote-request-parties/`, T044 – T048).

The Admin UI of `@endora-commerce/mod-quote-requests` now shows and edits the quote's buyer, contact and payer:

- **Create quote request**: the buyer is chosen first, by name or tax ID through the branch search (each branch named with its head office). The contact is then chosen from the buyer's accounts and its head office's, grouped. The payer is preset when the buyer has one preset; with several payer links nothing is preset and Save waits for a pick. A preset follows the sales channel chosen; a payer the operator picked stays while the channel still offers it, and the screen says when it does not. Only the buyer's own sales channels are offered. This replaces the customer picker.
- **Quote detail**: a parties card shows buyer, payer (once, when it is the buyer) and contact, with their states in words (payer not set, payer fixed, deleted, head-office account, inactive, blocked, left). *Change customer* changes what the quote's state allows, shows only the route's own refusals in the server's words, says before Save that a new contact on a shared quote is e-mailed the quote, and re-reads a quote changed meanwhile. A currency badge names the quote's currency.
- **List**: *Payer* and *Currency* columns; *Buyer* and *Contact* column headers; filters by buyer, payer, contact and currency. Totals stay in their own currency. No raw ids are shown.
- **History** names each party a change replaced and set; the PDF preview canvas prints the payer.
- No party links to an Organization's card, so a representative may see a payer or head office they cannot open.

The module's English and Polish bundles gain the `parties.*`, `list.column.*`, `list.filter.*` and `history.party*` keys these screens read. A deployment that overrides the module's admin strings should review them.
