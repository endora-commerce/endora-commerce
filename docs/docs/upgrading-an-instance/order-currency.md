---
title: Check delivery currencies before upgrading
description: Check active delivery methods against each sales channel's order currency before upgrading.
---

# Check delivery currencies before upgrading

Orders now use their basket lines' currency, not the selected delivery method's.
Mixed-currency baskets and methods in a different currency are refused with
`409 ORDER_CURRENCY_MISMATCH` before totals or stock reservations. **A channel
without an active compatible delivery method cannot accept orders in its default
currency after the upgrade.** Before deploying, use this read-only query to find
active channels without a compatible active method:

```sql
SELECT sc.code, sc.default_currency
FROM sales_channels AS sc
WHERE sc.active = true
  AND NOT EXISTS (
    SELECT 1 FROM delivery_methods AS dm
    WHERE dm.status = 'active'
      AND dm.currency = sc.default_currency
      AND (
        NOT EXISTS (
          SELECT 1 FROM sales_channel_delivery_methods AS assignments
          WHERE assignments.delivery_method_id = dm.id
        )
        OR EXISTS (
          SELECT 1 FROM sales_channel_delivery_methods AS assignment
          WHERE assignment.delivery_method_id = dm.id
            AND assignment.sales_channel_id = sc.id
        )
      )
  );
```

For each returned channel, configure an active method in its default currency
and make it available there. A method with no channel assignments is available
in every channel. Check other currencies used by historical agreed prices and
quote baskets separately; the query checks the **default** currency only.
Currency, active status and channel assignment do not guarantee availability:
the delivery-methods module must be enabled, and organization allow-lists and
shipping-adapter eligibility can restrict methods further.
