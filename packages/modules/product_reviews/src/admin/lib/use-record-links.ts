import { useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';

/** Which of the records a review names the operator can open: a link to any other would answer 403. */
export function useRecordLinks(): { readonly product: boolean; readonly customer: boolean; readonly order: boolean } {
  const isVisible = useSurfaceVisibility();
  return {
    product: isVisible({ requiredPermission: 'catalog:read' }),
    customer: isVisible({ requiredPermission: 'customers:read' }),
    order: isVisible({ requiredPermission: 'orders:read' }),
  };
}
