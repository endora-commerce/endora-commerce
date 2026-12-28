---
'@endora-commerce/mod-orders': minor
---

The confirmation e-mail of a company's order with more than 100 lines is no longer cut off by mail programs that stop at about 102 KB (#3670). It shows the first 100 lines, how many more there are, and a link to the order in the buyer's account, then the totals and the addresses. An order of up to 100 lines, and any order placed on a personal account, shows every line.

Texts that were changed and use the *Order summary* block do the same without being edited. A text with its own loop over `order.items` still gets every line. The new variables `order.firstItems`, `order.moreItemsCount`, `order.moreItemsText`, `order.moreItemsLinkText` and `order.moreItemsUrl` let it shorten a long order the same way.
