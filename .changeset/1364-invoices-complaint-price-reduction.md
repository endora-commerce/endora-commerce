---
'@endora-commerce/mod-invoices': minor
---

Issue #1364 — a complaint settled with a refund or a credit before a proforma is issued is shown on that proforma as a price reduction of the goods the buyer keeps, so the proforma is what was paid less what was refunded. The line (`line_kind` `price_reduction`, named *Obniżka ceny (reklamacja): product*) has quantity 0, the product's VAT rate, unit and order item, and a negative value: its net comes from the rate row's target and it carries no discount. Per order line it is netted against what a return withheld: one `retained` line, one price reduction, or none. Every complaint whose settlement is recorded counts, whatever state its refund is in, so a refund still waiting for a person shows as an overpayment until it is paid. With `returns` switched off nothing changes. A VAT invoice never carries the line: see the issue #2754 changeset.

**Behaviour change on upgrade.** A proforma can now carry a line with `quantity` 0 and a negative `netValue` at a non-zero VAT rate, a shape only corrections had before. Read its value from `netValue` / `grossValue`.
