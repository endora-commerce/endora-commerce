---
"@endora-commerce/mod-orders": minor
---

`POST /api/v1/orders` takes an optional `extensions` and hands it to the `order.place` command hooks, each present hook module receiving its own module's slice inside the placement (#2681). A key no present hook module on `order.place` takes is refused with `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written, the basket intact; a body without `extensions` is placed exactly as before. The buyer writes these values: a hook on `order.place` parses its slice with its own schema and takes nothing in it as a price, a permission or the id of another organization. Who placed the order is still decided from the signed-in actor, never from the body.
