---
title: Check delivery currencies before upgrading
description: Check active delivery methods against each sales channel's default currency before upgrading.
---

# Check delivery currencies before upgrading

The sales channel's `defaultCurrency` is the order currency, regardless of stored
basket-line, quote or delivery-method currencies. **A channel without an active
delivery method in that currency cannot accept orders after the upgrade.** Before
deploying, use this read-only query to find active channels without a matching
active method:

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

For each returned channel, configure an active method in its `defaultCurrency`
and offer it there. A method with no channel assignments is offered in every
channel. This query checks only currency, active status and channel bindings:
the delivery-methods module and adapter must be available, and organization
restrictions and adapter eligibility can still hide a method from a buyer.

Checkout lists methods in the channel currency. Preview refuses an incompatible
delivery method or pricing-confirmed incompatible basket lines with
`409 ORDER_CURRENCY_MISMATCH`; placement also checks directly submitted method
IDs and lines before financial writes or stock reservation. A stale line price
does not make preview persist a reprice or refuse price drift: placement returns
`CART_PRICE_CHANGED`, refreshes prices after rollback, and the buyer can retry.
There is no automatic currency conversion. Changing a channel's currency leaves
existing open quotes in their original currency; quotes that no longer match the
channel currency cannot be ordered. Review open quotes before changing currency
and agree new quotes in the current currency where necessary.
