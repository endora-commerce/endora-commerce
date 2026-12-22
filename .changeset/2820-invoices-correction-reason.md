---
'@endora-commerce/mod-invoices': minor
---

A corrective invoice states, once for the whole document, why it corrects and what caused it.

- A new correction stores `correctionReason`: the reason of its lines without the product, from the same wording and in the invoice's language, such as *Zwrot towaru (zwrot RMA-… z dnia 2026-12-11)*. Lines that state different reasons give each reason once, joined with `; `. A text longer than 256 characters first lists fewer of the complaints a returned line folds in, ending the list with `…` and always keeping the return and its day; still too long, it keeps as many whole reasons as fit and ends with `; …`. A correction that credits only the delivery or the surcharge states its return. A caller that sends no return day gets the same wording without the day, such as *Zwrot towaru (zwrot RMA-…)*, so every new correction has a reason; the line names of such a caller stay the bare product names.
- It also stores `correctionCause`: `return`, `complaint`, `refused_parcel`, or `mixed` when more than one applies, such as a line returned in full after the complaints it folds in.
- Both are on `GET /api/v1/admin/invoices/:id`, on the `invoiceReadPort` record and on the `invoice.corrected.v1` payload. They are `null` on any other kind of invoice and on a correction issued before this release. Migration `20261222T073820_invoices_correction_reason` adds the two nullable columns and fills in nothing.
- The correction PDF prints the reason under the title, labelled by the new key `pdf.label.correctionReason` (*Przyczyna korekty* in Polish, *Reason for correction* in English).
- A complaint's price reduction is named *Uznana reklamacja (RMA-… uzgodniona 2026-12-10) – obniżka ceny: product* in Polish and *Accepted complaint (RMA-… agreed 2026-12-10) – price reduction: product* in English (`lines.priceReductionAgreed`, and `lines.priceReductionAgreedUnreferenced` without the RMA number). Lines already issued keep their name.
