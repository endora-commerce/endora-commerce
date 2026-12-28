---
'@endora-commerce/email-components': minor
---

The *Order summary* e-mail block shows the first lines of a long order, how many more there are, and a link to the order, when the e-mail gives it `order.firstItems`, `order.moreItemsText`, `order.moreItemsLinkText` and `order.moreItemsUrl` (#3670). An e-mail that gives only `order.items` shows every line, as before.

An e-mail template's `{{if path}}` takes an `{{else}}`. A template that already had the text `{{else}}` inside an `{{if}}` sent it as written; now it separates the two parts.
