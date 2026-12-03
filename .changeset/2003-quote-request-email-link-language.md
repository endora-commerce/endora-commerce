---
"@endora-commerce/mod-quote-requests": patch
---

The link in a customer quote request e-mail now points to the storefront page in the e-mail's
language (issue #2003). The `quote.url` variable is built with `storefrontPagePathFor` from
`@endora-commerce/contracts`, the same way the invoice, customer, MFA and newsletter e-mails build
their links. It uses the request's sales channel and the language the e-mail is rendered in. On a
Polish channel the link is now `<storefront>/pl/quote-requests/<id>`; before, it was
`<storefront>/quote-requests/<id>` with no language prefix. A channel that does not prefix its
default language still gets the unprefixed path. The customer notification centre entry and the
push keep the unprefixed path, because the storefront adds the language prefix to those itself.
No setting, permission, template or migration changes.
