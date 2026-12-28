import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  ProductReviewAdminDetail,
  ProductReviewAdminListResponse,
  ProductReviewAdminRow,
  ProductReviewAdminSummariesResponse,
  ProductReviewBulkModerateInput,
  ProductReviewBulkModerateResponse,
  ProductReviewRedactInput,
  ProductReviewRejectInput,
  SalesChannelListResponse,
} from '@endora-commerce/contracts';

/**
 * The admin API of `product_reviews` (`specs/215-product-reviews/contracts/admin-api.md`), typed by the
 * schemas in `@endora-commerce/contracts`. Every answer but the delete's is `{ data }`.
 */

type Wrap<T> = { data: T };
const unwrap = <T>(request: Promise<Wrap<T>>): Promise<T> => request.then((response) => response.data);

const BASE = '/api/v1/admin/product-reviews';

export const productReviewsClient = {
  /** `query` is a whole query string, `?…` (`reviewListQuery`). */
  list: (query: string): Promise<ProductReviewAdminListResponse> =>
    unwrap(apiClient.get<Wrap<ProductReviewAdminListResponse>>(`${BASE}${query}`)),

  detail: (id: string): Promise<ProductReviewAdminDetail> =>
    unwrap(apiClient.get<Wrap<ProductReviewAdminDetail>>(`${BASE}/${encodeURIComponent(id)}`)),

  /** Per writing channel; `channels` is empty for a product without reviews, which is not an error. */
  summaries: (productId: string): Promise<ProductReviewAdminSummariesResponse> =>
    unwrap(
      apiClient.get<Wrap<ProductReviewAdminSummariesResponse>>(
        `${BASE}/summaries?productId=${encodeURIComponent(productId)}`,
      ),
    ),

  approve: (id: string, expectedVersion: number): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.post<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/approve`, { expectedVersion })),

  reject: (id: string, input: ProductReviewRejectInput): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.post<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/reject`, input)),

  bulk: (input: ProductReviewBulkModerateInput): Promise<ProductReviewBulkModerateResponse> =>
    unwrap(apiClient.post<Wrap<ProductReviewBulkModerateResponse>>(`${BASE}/bulk-moderate`, input)),

  redact: (id: string, input: ProductReviewRedactInput): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.put<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/content`, input)),

  setReply: (id: string, body: string): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.put<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/reply`, { body })),

  removeReply: (id: string): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.delete<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/reply`)),

  dismissReports: (id: string): Promise<ProductReviewAdminRow> =>
    unwrap(apiClient.post<Wrap<ProductReviewAdminRow>>(`${BASE}/${encodeURIComponent(id)}/reports/dismiss`, {})),

  /** `204`: nothing to unwrap. */
  remove: async (id: string): Promise<void> => {
    await apiClient.delete<void>(`${BASE}/${encodeURIComponent(id)}`);
  },

  /**
   * Every sales channel, for the names the rows and the summary table show and the channel filter. The
   * `sales_channels` list the kit's channel picker reads; a module depends on no other module's code.
   */
  salesChannels: (): Promise<SalesChannelListResponse> =>
    apiClient.get<SalesChannelListResponse>('/api/v1/admin/sales-channels?pageSize=200&activeOnly=false'),
};
