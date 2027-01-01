---
'@endora-commerce/mod-promotions': minor
---

The promotion form shows and changes the start, the end, the minimum cart value, the organization and the customer group of a promotion. Dates are in the time zone of the default sales channel, which the form names. Older limits to products, categories and other criteria are listed by name, can be removed, and are marked when the chosen action or free delivery ignores them.

The list says *Scheduled*, *Active*, *Ended* or *Off* in place of *Active: yes*, on a phone too, and can be filtered by it.

In the API, `minCartSubtotal: null` now clears the minimum; it used to be ignored. An end that is not later than the start is refused with `400`, unless both dates are already stored that way.
