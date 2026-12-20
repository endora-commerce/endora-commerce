import type { SeoEntityType } from '@endora-commerce/contracts';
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
