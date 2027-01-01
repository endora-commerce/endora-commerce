---
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-delivery-methods": minor
---

The order-status pickers of payment and delivery methods offer the shop's own order statuses, named in the admin's language, a status the shop added included (#3976). `GET /api/v1/admin/order-statuses` answers `{ data: [{ code, name, defaultName, isTerminal }] }` in lifecycle order, or `503 ORDER_STATUSES_UNAVAILABLE` while the statuses cannot be read. A save naming a status the shop does not have answers `422 VALIDATION_FAILED` with the field in `details` (it was `400`); while the statuses cannot be read, a save keeping every status passes and one changing a status is refused with `503 ORDER_STATUSES_UNAVAILABLE`. A stored status the shop has deleted is shown as *Deleted status (`code`)* with a warning, and the list marks the method. Both modules declare a `degrades-without` edge on `orders:orderReadPort`; the `paymentOrderStatusRegistry` and `shippingOrderStatusRegistry` registrations are gone.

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
