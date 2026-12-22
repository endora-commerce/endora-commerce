import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * Filter landing pages — `specs/218-filter-landing-pages/` (issue #2668).
 *
 * Operator-chosen filter combinations of a category, each with its own address, content and
 * sitemap entry, per sales channel and language.
 */
export const manifest = defineModuleManifest({
  id: 'filter_landing_pages',
  name: 'Filter landing pages',
  description: 'Filter landing pages: chosen filter combinations of a category, each with its own address and content.',
  version: '1.0.0',
  dependencies: ['auth', 'catalog', 'settings'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
});
