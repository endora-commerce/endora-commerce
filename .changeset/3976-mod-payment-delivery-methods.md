---
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-delivery-methods": minor
---

**Breaking.** For API clients of the payment- and delivery-method admin routes (#3976) — see *Payment and delivery methods use the shop's own order statuses* in the 0.119.0 upgrade notes. `GET /api/v1/admin/order-statuses` answers `{ data: [{ code, name, defaultName, isTerminal }] }` in lifecycle order: `label` is gone, and `name` holds every language the shop named the status in. It answers `503 ORDER_STATUSES_UNAVAILABLE` while the statuses cannot be read, which is new. A save naming a status the shop does not have answers `422 VALIDATION_FAILED` with the field in `details`; it was `400 VALIDATION_FAILED`.

The order-status pickers of payment and delivery methods offer the shop's own order statuses, named in the admin's language, a status the shop added included. The delivery-method form reads them from `GET /api/v1/admin/delivery-methods/order-statuses`, gated on `delivery_methods:read`, so it keeps them with `payment_methods` switched off; `GET /api/v1/admin/order-statuses` stays, on `payment_methods:read` or `delivery_methods:read`. A save checks only what it changes: a status it sends that differs from the stored one, and on a new method every status it is created with, a default included — a refused default is named as the default. A stored status the shop has deleted blocks no other change; it is shown as *Deleted status (`code`)* with a warning, and the list marks the method. A terminal status newly set as a payment method's pending status is refused with `422`, because an order placed straight into it skips the steps that lead to it; a stored one is only warned about, in the form and in the list. Refusals are answered in the reader's language. While the statuses cannot be read, a save that changes no status passes and one sending a changed status is refused with `503 ORDER_STATUSES_UNAVAILABLE`. A method an adapter installs keeps the statuses the adapter names, unchecked. Both modules declare a `degrades-without` edge on `orders:orderReadPort`; the `paymentOrderStatusRegistry` and `shippingOrderStatusRegistry` registrations are gone.

**Upgrade note.** The upgrade changes no stored method. The list of methods marks every method that stores a deleted status; to list them beforehand, run this read-only query:

```sql
SELECT 'payment' AS method_type, m.code AS method_code, s.field, s.status
FROM payment_methods m
CROSS JOIN LATERAL (VALUES
  ('statusOnPending', m.status_on_pending),
  ('statusOnSuccess', m.status_on_success),
  ('statusOnFailure', m.status_on_failure)
) AS s(field, status)
WHERE s.status IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM order_statuses o WHERE o.code = s.status)
UNION ALL
SELECT 'delivery', m.code, s.field, s.status
FROM delivery_methods m
CROSS JOIN LATERAL (VALUES
  ('statusOnSuccess', m.status_on_success),
  ('statusOnFailure', m.status_on_failure)
) AS s(field, status)
WHERE NOT EXISTS (SELECT 1 FROM order_statuses o WHERE o.code = s.status)
ORDER BY 1, 2, 3;
```

**Uwaga do aktualizacji.** Aktualizacja nie zmienia żadnej zapisanej metody. Lista metod oznacza każdą metodę, która zapisała usunięty status; aby wyświetlić je wcześniej, uruchom powyższe zapytanie — niczego ono nie zmienia.
