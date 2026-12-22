import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { FilterLandingPage } from './entities/filter-landing-page.entity.js';
import { FilterLandingPageLanguage } from './entities/filter-landing-page-language.entity.js';

/**
 * `filter_landing_pages` — composition root (`specs/218-filter-landing-pages/`).
 */
export function registerModule(_ctx: ModuleContext): void {
  // Composed in later tasks of the feature (T016).
}

export const entities = [FilterLandingPage, FilterLandingPageLanguage];
