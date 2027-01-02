import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  DeliveryMethodAdapterOption,
  DeliveryMethodAvailability,
  OrderStatusOption,
} from '@endora-commerce/contracts';

export type { OrderStatusOption };
/**
 * Typed admin client for delivery (shipping) methods (feature 035). Wraps the
 * shared apiClient with the adapter-aware endpoints.
 */
export interface AdminDeliveryMethod {
  id: string;
  code: string;
  adapter: string;
  name: Record<string, string>;
  cost: { amount: number; currency: string };
  status: 'active' | 'inactive';
  statusOnSuccess: string;
  statusOnFailure: string;
  salesChannelIds: string[];
  rendererKey: string | null;
  /** Whether checkout can offer the method, and the module that decides it. */
  availability: DeliveryMethodAvailability;
}

export type { DeliveryMethodAdapterOption };

export interface DeliveryMethodUpsertBody {
  code: string;
  name: Record<string, string>;
  cost: number;
  currency: string;
  adapter?: string;
  status?: 'active' | 'inactive';
  statusOnSuccess?: string;
  statusOnFailure?: string;
  salesChannelIds?: string[];
}

export const deliveryMethodsClient = {
  async list(): Promise<AdminDeliveryMethod[]> {
    const res = await apiClient.get<{ data: AdminDeliveryMethod[] }>(
      '/api/v1/admin/delivery-methods',
    );
    return res.data;
  },

  /** The adapters a method may be bound to: registered, and their module switched on. */
  async adapters(): Promise<DeliveryMethodAdapterOption[]> {
    const res = await apiClient.get<{ data: DeliveryMethodAdapterOption[] }>(
      '/api/v1/admin/delivery-methods/adapters',
    );
    return res.data;
  },

  /**
   * The shop's configured order statuses, in lifecycle order, with every name
   * (issue #3976). Rejects with a `503 ORDER_STATUSES_UNAVAILABLE` while
   * `orders` cannot answer. This module's own route, so the form keeps its
   * statuses with `payment_methods` switched off.
   */
  async orderStatuses(): Promise<OrderStatusOption[]> {
    const res = await apiClient.get<{ data: OrderStatusOption[] }>('/api/v1/admin/delivery-methods/order-statuses');
    return res.data;
  },

  async upsert(code: string, body: DeliveryMethodUpsertBody): Promise<AdminDeliveryMethod> {
    const res = await apiClient.put<{ data: AdminDeliveryMethod }>(
      `/api/v1/admin/delivery-methods/${encodeURIComponent(code)}`,
      body,
    );
    return res.data;
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete<void>(`/api/v1/admin/delivery-methods/${id}`);
  },
};
