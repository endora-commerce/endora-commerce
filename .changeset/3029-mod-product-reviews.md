---
"@endora-commerce/mod-product-reviews": minor
---

The review-request e-mail carries `List-Unsubscribe` and, on an `https` storefront, `List-Unsubscribe-Post`, so a mail program can offer its own button that withdraws the consent to review requests with one click (RFC 8058). The address is the storefront's `/consent/withdraw/one-click`, with the same token as the withdrawal link in the e-mail: its POST withdraws that one consent on that sales channel without a sign-in, and a GET of it withdraws nothing and leads to the link's page. Mail programs show the button only for an e-mail whose DKIM signature covers both headers; the mail service that sends it signs it (#3029).
