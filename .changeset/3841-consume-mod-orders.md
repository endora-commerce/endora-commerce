---
"@endora-commerce/mod-orders": minor
---

**Breaking.** A sent order's pieces now leave the stock by default (#3841). When an order first enters the status in the new setting `orders.stock.sent_status` (default `shipment_sent`), or `completed`, which always counts, its follow-up `stock.consume` takes its pieces off `on_hand` and `reserved` in `inventory`. Cancelling a sent order, also one moved back from sent first, gives nothing back to the stock: the pieces are taken off instead of being released, and the admin cancel dialog lists what to add back by hand when the parcel returns. An order a source system confirmed is left to that system's stock synchronisation in the warehouses it synchronises: neither sending nor cancelling it takes off or releases those allocations, and the system's next completed run releases them. With the switch off, a cancellation releases the reservation as before, whatever status the order is cancelled from. The new setting `orders.stock.consume_on_sent` (default on) turns all of this off: switch it off before the upgrade's first order is sent to keep the old behaviour.

Orders sent before the upgrade are not taken off by the upgrade itself. Such an order is taken off when it next moves to `completed`, leaves its sent status or is cancelled from it; one moved back from sent before the upgrade is released on cancellation, as before.

Also new: `orders.sent_at`, the moment the order was first seen sent, stamped once; `orderReadPort.listSentLines` now also answers the lines of an order with `sent_at` set; and the refund mark reads the sent status from the setting.
