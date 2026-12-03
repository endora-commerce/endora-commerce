# Quickstart: verifying feature 194 by hand

Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup` (once), and
`pnpm run dev`. Sign in to the storefront as a seeded B2B buyer whose role holds `carts.create`.

1. **Partial build.**
   - In the Admin UI, take a product the buyer can see (D). Take a second product (H) and remove it
     from the storefront's sales channel assortment.
   - On the storefront, open *Quick order* and paste:

     ```text
     sku,quantity
     <D's SKU>,1
     <H's SKU>,5
     NO-SUCH-SKU,1
     ```

     The import marks `NO-SUCH-SKU` as *Product not found*. If H was removed before the import, the
     import marks H the same way. To exercise the build path, remove H from the channel **after**
     the import and before you choose *Add to basket*.
   - Expect: "1 of 2 lines added", a basket link, and H's SKU under *Not added to the cart* with
     the same *Product not found* wording. H is now in the rejected-rows table and D is gone from
     the preview.
2. **Nothing added.** Remove the last buildable line's product from the channel and build again.
   Expect "No lines were added to your cart", no checkout link, and the line kept.
3. **Refused line.** Mark a product quote-only and build it with D. Expect D added, and the
   quote-only line kept as a recognised row reading the quote-only sentence. Switching the target to
   *quote request* builds it.
4. **API.**

   ```bash
   curl -s -X POST "$API/api/v1/quick-order/build" -H 'content-type: application/json' \
     -b "$BUYER_COOKIE" -d '{"target":"cart","items":[{"productId":"<D>","quantity":1},{"productId":"00000000-0000-4000-8000-000000000000","quantity":1}]}'
   ```

   Expect `200`, `addedCount: 1`, and
   `rejected: [{ index: 1, …, reason: 'product_not_found' }]` with no other fields.
5. **Operator.** In Admin, open *Quick order on behalf* and repeat step 1 for the buyer. The alert
   lists H's line as *Product not found*.
