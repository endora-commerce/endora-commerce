import { createContext, useContext } from 'react';
import type { DeclaredFormController } from '@endora-commerce/admin-kit/components';

/**
 * `specs/193-admin-form-extensions/` WP-P2 (FR-121, FR-127) — the declared form `product.edit`
 * of the editor's adopted sections (*Content* from WP-P2, *Availability* from WP-P3, *Identity*
 * from WP-P4, *Categories* from WP-P5), held by the editor itself rather than by the tab, so the
 * slot values an operator staged survive a tab switch and fold into the editor's one Save
 * (FR-016): `ProductEditor` builds it with `useProductContentFormController` (`DetailsTab.tsx`,
 * beside the sections' renderers and their zone mounts), reads the slot values with
 * `?extensions=` and saves them on `product.update`; `IdentitySection`, `ContentSection`,
 * `AvailabilitySection` and `CategoriesSection` render it from here.
 */

/** Where the slot values' read stands: no slot rendered, reading, failed, or read. */
export type ProductSlotRead = 'none' | 'loading' | 'failed' | 'loaded';

export interface ProductContentForm {
  readonly declared: DeclaredFormController;
  readonly slotRead: ProductSlotRead;
  /** Reads the slot values again, after a failed read. */
  retrySlotRead(): void;
}

const Context = createContext<ProductContentForm | null>(null);
export const ProductContentFormProvider = Context.Provider;

export function useProductContentForm(): ProductContentForm {
  const value = useContext(Context);
  if (!value) throw new Error('useProductContentForm outside ProductContentFormProvider');
  return value;
}

/** The slot values the declared form would submit: `{ <moduleId>: { <key>: value } }`, changed keys only. */
export function changedSlotValues(declared: DeclaredFormController): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  return declared.submission().extensions ?? {};
}

/** How many slot fields hold a change. */
export function changedSlotCount(declared: DeclaredFormController): number {
  return Object.values(changedSlotValues(declared)).reduce((sum, slice) => sum + Object.keys(slice).length, 0);
}
