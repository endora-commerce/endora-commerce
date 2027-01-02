import type {
  StockSettlement,
  StockSettlementItem,
  StockSettlementItemState,
  StockSettlementOutcome,
  StockSettlementPrepareBody,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #3898, part 3 — the screen's calls to
 * `packages/modules/orders/src/backend/routes.stock-settlement.ts`.
 */
const BASE = '/api/v1/admin/orders/stock-settlement';

export interface StockSettlementItemsFilter {
  readonly outcome?: StockSettlementOutcome | undefined;
  readonly reason?: string | undefined;
  readonly state?: StockSettlementItemState | undefined;
  readonly cursor?: string | null | undefined;
  readonly limit?: number | undefined;
}

export interface StockSettlementItemsPage {
  readonly lines: StockSettlementItem[];
  readonly total: number;
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

export const stockSettlementApi = {
  async readCurrent(): Promise<StockSettlement | null> {
    return (await apiClient.get<{ data: StockSettlement | null }>(BASE)).data;
  },
  async readItems(settlementId: string, wanted: StockSettlementItemsFilter): Promise<StockSettlementItemsPage> {
    const search = new URLSearchParams({
      ...(wanted.outcome ? { outcome: wanted.outcome } : {}),
      ...(wanted.reason ? { reason: wanted.reason } : {}),
      ...(wanted.state ? { state: wanted.state } : {}),
      ...(wanted.cursor ? { cursor: wanted.cursor } : {}),
      limit: String(wanted.limit ?? 50),
    });
    const res = await apiClient.get<{
      data: StockSettlementItem[];
      total: number;
      pagination: { cursor: string | null; hasMore: boolean };
    }>(`${BASE}/${settlementId}/items?${search}`);
    return { lines: res.data, total: res.total, cursor: res.pagination.cursor, hasMore: res.pagination.hasMore };
  },
  /**
   * Opens a preview, or — given `continues`, the preview on screen — carries on that one only: the
   * server refuses rather than open a new settlement when it is no longer the open one (issue #3997).
   */
  async prepareSettlement(continues?: string): Promise<{ settlementId: string }> {
    if (continues === undefined) return (await apiClient.post<{ data: { settlementId: string } }>(BASE)).data;
    const body: StockSettlementPrepareBody = { settlementId: continues };
    return (await apiClient.post<{ data: { settlementId: string } }>(BASE, body)).data;
  },
  async confirmItems(id: string, itemIds: readonly string[]): Promise<{ confirmed: number; settlement: StockSettlement }> {
    return (await apiClient.post<{ data: { confirmed: number; settlement: StockSettlement } }>(`${BASE}/${id}/confirm`, { itemIds })).data;
  },
  async applySettlement(id: string): Promise<void> {
    await apiClient.post(`${BASE}/${id}/apply`);
  },
  async abandonSettlement(id: string): Promise<StockSettlement> {
    return (await apiClient.post<{ data: StockSettlement }>(`${BASE}/${id}/abandon`)).data;
  },
};

/**
 * What a settlement's preview would write: the pieces on hand loses (the consumes), the pieces
 * reserved loses (the consumes and the frees together), and the distinct products either changes.
 */
export function writeScope(settlement: StockSettlement): { consume: number; reserved: number; products: number } {
  const totals = settlement.totals;
  if (!totals) return { consume: 0, reserved: 0, products: 0 };
  const consume = totals.byOutcome.consume.units;
  const reserved = consume + totals.byOutcome.free.units;
  const products = totals.products.filter(
    (product) => product.onHandBefore !== product.onHandAfter || product.reservedBefore !== product.reservedAfter,
  ).length;
  return { consume, reserved, products };
}

/** How far an apply has got, out of the items it has to look at. */
export function applyProgress(settlement: StockSettlement): { done: number; total: number } {
  const { items, pending } = settlement.progress;
  return { done: items - pending, total: items };
}
