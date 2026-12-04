---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: the PDF prints the buyer's billing address** (`specs/199-quote-request-parties/`, A-1).

The quote PDF's buyer block prints the buyer's default billing address, as the quote card and the storefront show it, instead of its registered address. This holds whether or not the buyer is the payer; a payer that is the buyer still prints once, as the buyer. A buyer without a default billing address prints none.
