---
'@endora-commerce/mod-quote-requests': minor
---

The anonymisation of a customer account also removes the customer's own texts from quote requests (#3914): the note on a request, the notes on its lines, the reason of a declined offer, their copies in revisions, in the history and on requests made from the customer's, and the addresses in the *PDF sent* entries of requests the customer is the contact of. The requests, lines, prices, statuses and dates stay, and so do the texts of colleagues and administrators, unless one contains the whole of the customer's. A daily pass does the same for accounts anonymised before the upgrade. The module's one new table is `quote_request_customer_erasures`.
