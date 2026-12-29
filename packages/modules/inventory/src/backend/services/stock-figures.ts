/**
 * Issue #3841 — what the reserved pieces of a stock row are.
 *
 * An order's pieces are reserved at placement and stay reserved, and counted in `on_hand`, until a
 * cancellation or a stock synchronisation naming its source system releases them. So once an order
 * is sent, its pieces are counted on hand although they are no longer on the shelf, and an
 * operator who counts the shelf has to add them. These are the figures that tell them how many.
 */
export interface ReservedSplit {
  reserved: number;
  reservedNotSent: number;
  reservedSent: number;
  available: number;
}

/** `sent` pieces of a row holding `reserved`: never more than reserved, so a counter corrected by hand leaves nothing negative. */
export function splitReserved(onHand: number, reserved: number, sent: number): ReservedSplit {
  const reservedSent = Math.min(Math.max(0, sent), reserved);
  return { reserved, reservedNotSent: reserved - reservedSent, reservedSent, available: onHand - reserved };
}

export function cumulativeFigures(rows: readonly ReservedSplit[]): {
  cumulativeReserved: number;
  cumulativeReservedNotSent: number;
  cumulativeReservedSent: number;
  cumulativeAvailable: number;
} {
  const sum = (pick: (row: ReservedSplit) => number): number => rows.reduce((total, row) => total + pick(row), 0);
  return {
    cumulativeReserved: sum((row) => row.reserved),
    cumulativeReservedNotSent: sum((row) => row.reservedNotSent),
    cumulativeReservedSent: sum((row) => row.reservedSent),
    cumulativeAvailable: sum((row) => row.available),
  };
}

/** A `stock_levels` row the sent pieces are placed on. */
export interface SentRow {
  id: string;
  productId: string;
  variantId: string | null;
  warehouseId: string;
}

const SEPARATOR = '/';

/** The key an allocation on `stockLevelId`, naming `variantId`, is summed under. */
export function sentKey(stockLevelId: string, variantId: string | null): string {
  return `${stockLevelId}${SEPARATOR}${variantId ?? ''}`;
}

/**
 * Sent pieces as `inventory` sums them in SQL: per `key` (see {@link sentKey}) for the allocations
 * that name their row, and per product, variant and warehouse of the line for those that do not.
 */
export interface SentSums {
  byKey: Array<{ key: string; quantity: number }>;
  byLine: Array<{ productId: string; variantId: string | null; warehouseId: string; quantity: number }>;
}

/** Sent pieces by `stock_levels` row id, and by `<variant id>:<warehouse id>` for the variant they name. */
export interface PlacedSent {
  byRow: Map<string, number>;
  byVariantWarehouse: Map<string, number>;
}

/**
 * Places the sums on `rows`. A sum by key is of the allocations that name their row. A sum by
 * line is of those made before an allocation recorded its row (before 0.118.0): it is placed the way
 * the release places it, on the row of the line's own (product, variant, warehouse), and only for
 * the products in `productIds`. A key that names no row of `rows` is ignored.
 */
export function placeSent(rows: readonly SentRow[], answer: SentSums, productIds: ReadonlySet<string>): PlacedSent {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byLineKey = new Map(rows.map((row) => [`${row.productId}|${row.variantId ?? ''}|${row.warehouseId}`, row]));
  const byRow = new Map<string, number>();
  const byVariantWarehouse = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, quantity: number): void => {
    map.set(key, (map.get(key) ?? 0) + quantity);
  };
  for (const { key, quantity } of answer.byKey) {
    const at = key.indexOf(SEPARATOR);
    const row = at < 0 ? undefined : byId.get(key.slice(0, at));
    if (!row) continue;
    add(byRow, row.id, quantity);
    const variantId = key.slice(at + 1);
    if (variantId !== '') add(byVariantWarehouse, `${variantId}:${row.warehouseId}`, quantity);
  }
  for (const line of answer.byLine) {
    if (!productIds.has(line.productId)) continue;
    const row = byLineKey.get(`${line.productId}|${line.variantId ?? ''}|${line.warehouseId}`);
    if (row) add(byRow, row.id, line.quantity);
    if (line.variantId !== null) add(byVariantWarehouse, `${line.variantId}:${line.warehouseId}`, line.quantity);
  }
  return { byRow, byVariantWarehouse };
}
