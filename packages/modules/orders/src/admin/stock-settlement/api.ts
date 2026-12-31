import type {
  StockSettlement,
  StockSettlementItem,
  StockSettlementItemState,
  StockSettlementOutcome,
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
  readonly items: StockSettlementItem[];
  readonly total: number;
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

export const stockSettlementApi = {
  async current(): Promise<StockSettlement | null> {
    return (await apiClient.get<{ data: StockSettlement | null }>(BASE)).data;
  },
  async get(id: string): Promise<StockSettlement> {
    return (await apiClient.get<{ data: StockSettlement }>(`${BASE}/${id}`)).data;
  },
  async items(id: string, filter: StockSettlementItemsFilter): Promise<StockSettlementItemsPage> {
    const query = new URLSearchParams();
    if (filter.outcome) query.set('outcome', filter.outcome);
    if (filter.reason) query.set('reason', filter.reason);
    if (filter.state) query.set('state', filter.state);
    if (filter.cursor) query.set('cursor', filter.cursor);
    query.set('limit', String(filter.limit ?? 50));
    const res = await apiClient.get<{
      data: StockSettlementItem[];
      total: number;
      pagination: { cursor: string | null; hasMore: boolean };
    }>(`${BASE}/${id}/items?${query.toString()}`);
    return { items: res.data, total: res.total, cursor: res.pagination.cursor, hasMore: res.pagination.hasMore };
  },
  async prepare(): Promise<{ settlementId: string }> {
    return (await apiClient.post<{ data: { settlementId: string } }>(BASE)).data;
  },
  async confirm(id: string, itemIds: readonly string[]): Promise<{ confirmed: number; settlement: StockSettlement }> {
    return (await apiClient.post<{ data: { confirmed: number; settlement: StockSettlement } }>(`${BASE}/${id}/confirm`, { itemIds })).data;
  },
  async apply(id: string): Promise<void> {
    await apiClient.post(`${BASE}/${id}/apply`);
  },
  async abandon(id: string): Promise<StockSettlement> {
    return (await apiClient.post<{ data: StockSettlement }>(`${BASE}/${id}/abandon`)).data;
  },
};

/** Pieces and distinct products a settlement's preview would write: consumes and frees. */
export function writeScope(settlement: StockSettlement): { pieces: number; products: number } {
  const totals = settlement.totals;
  if (!totals) return { pieces: 0, products: 0 };
  const pieces = totals.byOutcome.consume.units + totals.byOutcome.free.units;
  const products = totals.products.filter(
    (product) => product.onHandBefore !== product.onHandAfter || product.reservedBefore !== product.reservedAfter,
  ).length;
  return { pieces, products };
}

/** How far an apply has got, out of the items it has to look at. */
export function applyProgress(settlement: StockSettlement): { done: number; total: number } {
  const { items, pending } = settlement.progress;
  return { done: items - pending, total: items };
}
