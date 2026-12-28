---
"@endora-commerce/mod-quote-requests": minor
---

An open quote that shows another organization as its payer now shows that payer's VAT: its VAT status, and the country of the address the quote prints for it, else its registered country. Before, it was always the buyer's. This holds for the lists, the details in the admin and the storefront, and the PDF, so the gross total of such a quote can change; net prices stay. A request the customer sent keeps the buyer's VAT until its first response, because its payer is not shown before that. A quote that became an order keeps the rates of the order (#3309).
