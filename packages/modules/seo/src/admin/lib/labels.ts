import type { SeoEntityType, SeoMetaImportRevertResult } from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

/**
 * The seo module's enum labels (issue #1434). Every key is in the `seo`
 * bundle; read with `useTranslation('seo')`. Typed over the published union,
 * so a new entity type is a type error here until it has a label.
 */
export const seoEntityTypeLabels = defineEnumLabels<SeoEntityType>({
  product: 'entityType.product',
  category: 'entityType.category',
  cms_page: 'entityType.cms_page',
});

/** Why an undo left an override as it is (`seoMetaImportRevertResultSchema`, spec 216 FR-031). */
export const seoImportConflictReasonLabels = defineEnumLabels<SeoMetaImportRevertResult['conflicts'][number]['reason']>({
  changed_since_operation: 'recentImports.conflicts.reason.changed_since_operation',
  missing: 'recentImports.conflicts.reason.missing',
});

/**
 * What Recent imports says of an import, derived from its `revertible` and `undoStatus` (spec 216
 * FR-030): an import whose undo restored nothing keeps `none` and stays `revertible`.
 */
export type SeoImportUndoState = 'revertible' | 'reverted' | 'partiallyReverted' | 'notRevertible';

export const seoImportUndoStateLabels = defineEnumLabels<SeoImportUndoState>({
  revertible: 'recentImports.status.revertible',
  reverted: 'recentImports.status.reverted',
  partiallyReverted: 'recentImports.status.partiallyReverted',
  notRevertible: 'recentImports.status.notRevertible',
});
