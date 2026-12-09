---
"@endora-commerce/mod-crm": minor
"@endora-commerce/contracts": minor
---

Quote-led mode, after the UI review (`specs/203-quote-led-crm/` Checkpoint B):
- An Opportunity's `quoteRequest` carries the quote's `id` only for a reader who may open
  quotes. Every other reader gets the quote number alone.
- The Quotes board offers *New quote* to a reader who may open quotes. It says that closing
  stages follow the quote, and gives that same reason when a quote card is refused a closing
  column.
- A redirect (from the list, the create address, or an Opportunity's own address to its quote)
  leaves a one-line, dismissible notice saying why.
- Quote-led refusals are always worded from the bundle.
- The quote page's pairing answers are kept per signed-in reader and surface-flag set, and are
  dropped when the session ends.
- New strings use the corpus noun: Opportunity, *szansa sprzedażowa*.
