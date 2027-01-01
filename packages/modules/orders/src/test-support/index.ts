/**
 * `orders`' test support (`@endora-commerce/test-kit/support`): the tables of this module whose rows
 * must not survive from one test file into the next.
 *
 * The stock settlements (issue #3898) hang off no table the per-file truncate reaches, and at most
 * one may be open: a preview one file left open would refuse every later file's. The items are named
 * beside their settlements although they cascade from them today: a cascade is a property of
 * today's foreign keys, not a guarantee, and the reset should not depend on it.
 */
export const volatileTables: readonly string[] = ['order_stock_settlements', 'order_stock_settlement_items', 'order_stock_settlement_products'];
