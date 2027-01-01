import { useCallback } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';

/**
 * A catalogue name in the admin language, picked as every admin surface picks
 * it: the kit's `useAdminName()` (#2597 — the admin language, any enabled one,
 * then English, then any non-empty name, then `fallback`). Categories, products
 * and sales channels all arrive with `name` keyed by language tag; rendering
 * the map as it came would put an object into the tree.
 */
export function useLocalizedName(): (name: Record<string, string> | undefined, fallback: string) => string {
  const adminName = useAdminName();
  return useCallback(
    (name: Record<string, string> | undefined, fallback: string): string => adminName(name, fallback),
    [adminName],
  );
}
