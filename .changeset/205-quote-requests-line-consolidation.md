---
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-i18n": minor
---

New setting `quote_requests.consolidate_lines_on_conversion` (boolean, default off, per sales channel). When it is on for the basket's channel, converting an approved quote to a basket — by the customer or with the operator's *Prepare customer basket* — seeds quote lines with the same product, variant, agreed unit price and currency as one basket line whose quantity is their sum in base pieces; lines in different packaging units merge too, and lines that differ stay separate. The quote, its revisions and its PDF never change, reorder and admin order creation never merge, and with the setting off conversion is unchanged. The conversion's audit entries (`quote_request.convert_to_order`, `quote_request.prepare_customer_basket`) gain `quoteLineCount` and `consolidateLines`; the response's `itemCount` still counts basket lines. The admin quote screen says when matching lines were merged into the prepared basket (new core bundle key `rfq.detail.convert.successMerged`, en and pl).
