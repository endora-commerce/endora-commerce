/**
 * `invoices`' test support (`@endora-commerce/test-kit/support`): the tables of
 * this module whose rows must not survive from one test file into the next.
 *
 * **Why the debit notes are here (issue #2787, PR 3).** A debit note names its
 * sales channel and its order without a foreign key, so the harness's truncate
 * of `sales_channels` and `orders` does not reach it — while that truncate does
 * empty the number counters. A note one file issued therefore stood with its
 * number, and the next file's first note drew the same number and was refused
 * as a duplicate. `debit_note_lines` is named beside it although it cascades
 * from `debit_notes` today: a cascade is a property of today's foreign keys, not
 * a guarantee, and the reset should not depend on it.
 */
export const volatileTables: readonly string[] = ['debit_notes', 'debit_note_lines'];
