---
'@endora-commerce/mod-invoices': minor
---

Issue #1364 — a complaint settled with a refund or a credit before the first invoice is shown on that invoice and on a proforma as a price reduction of the goods the buyer keeps, so the invoice is what was paid less what was refunded. The line (`line_kind` `price_reduction`, named *Obniżka ceny (reklamacja): product*) has quantity 0, the product's VAT rate, unit and order item, and a negative value: its net comes from the rate row's target and it carries no discount. Per order line it is netted against what a return withheld: one `retained` line, one price reduction, or none. Every complaint whose settlement is recorded counts, whatever state its refund is in, so a refund still waiting for a person shows as an overpayment until it is paid. A price reduction alone is not a sale: an order returned in full is still refused.

A later correction of such an invoice reads its lines in the order the invoice lists them, counts the reduction as part of what the line still charges, never credits it again, and mirrors the goods line's unit and unit price. With `returns` switched off nothing changes. Invoices issued before the upgrade are not changed.

**Behaviour change on upgrade.** An invoice or a proforma can now carry a line with `quantity` 0 and a negative `netValue` at a non-zero VAT rate, a shape only corrections had before. Read its value from `netValue` / `grossValue`.
