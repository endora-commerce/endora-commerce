/**
 * `projects`' test support (`@endora-commerce/test-kit/support`): the tables of this
 * module whose rows must not survive from one test file into the next.
 *
 * `project_order_joins` has no foreign key — its key is another module's order — so a
 * row one file noted would otherwise stand for every later file on the same worker
 * database, and an unsettled one is work for every later file's order-join pass.
 */
export const volatileTables: readonly string[] = ['project_order_joins'];
