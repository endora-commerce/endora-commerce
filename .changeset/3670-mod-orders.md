---
'@endora-commerce/mod-orders': minor
---

The confirmation e-mail of a company's order with more than 100 lines is no longer cut off by mail programs that stop at about 102 KB (#3670). It shows the first 100 lines, how many more there are, and a link to the order in the buyer's account, then the totals and the addresses. An order of up to 100 lines, and any order placed on a personal account, shows every line.

Texts that were changed and use the *Order summary* block do the same without being edited. A text with its own loop over `order.items` still gets every line. The new variables `order.firstItems`, `order.moreItemsCount`, `order.moreItemsText`, `order.moreItemsLinkText` and `order.moreItemsUrl` let it shorten a long order the same way.

On a consumer's order of more than 100 lines, the button to withdraw from the contract stands above the products instead of at the end, where a mail program may no longer show it. It is there once. **A shop that changed the text of the order confirmation places the button itself**, with `order.withdrawalUrl`, which is filled on every consumer's order. Two new variables hold the place of the shipped text: `order.withdrawalUrlAboveItems` on an order of more than 100 lines, `order.withdrawalUrlBelowItems` on any other.
