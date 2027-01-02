---
'@endora-commerce/mod-promotions': minor
---

The promotion form shows and changes the start, the end, the minimum cart value, the organization and the customer group of a promotion. Dates are in the time zone of the default sales channel, which the form names. Older limits to products, categories and other criteria are listed by name, can be removed, and are marked when the chosen action or free delivery ignores them. An organization that was deleted or is outside the administrator's access is shown and cannot be changed there.

The list says *Scheduled*, *Active*, *Used up*, *Ended* or *Off* in place of *Active: yes*, on a phone too, and can be filtered by it.

In the API, `minCartSubtotal: null` now clears the minimum; it used to be ignored. An end that is not later than the start is refused with `400`, unless both dates are already stored that way.

The list says in a few words what *Buy X get Y free* and the other newer promotions give, in place of a dash. An action for one product offers the product picker in place of a field for its id; without `catalog:read` the field for the id stays.
