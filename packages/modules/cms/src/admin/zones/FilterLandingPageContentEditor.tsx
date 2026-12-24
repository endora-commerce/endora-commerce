import type { ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { ZoneContentCanvas } from '../components/ZoneContentCanvas.js';

/**
 * The Page Builder canvas on `filter_landing_pages`' landing page editor
 * (`specs/218-filter-landing-pages/` research R-6, `contracts/admin-api.md` §6) —
 * the twin of `CategoryContentEditor`, for one slot (the introduction above the
 * product grid, or the footer below it) of one language version.
 *
 * `filter_landing_pages` owns both documents, their storage and the page's one
 * save, and no editor; it mounts `filter_landing_page.content.editor` and this
 * module contributes the canvas. The direction is the category one, for the
 * same reason: this module is switchable, so the host names it nowhere, and a
 * contribution is filtered by this module's own presence and permission before
 * the chunk is fetched.
 *
 * The full block palette, as on a category's page content. The zone knows its
 * language, so the canvas offers Translate (feature 151); its result reaches
 * storage only through the host's save. **It never saves.**
 */
export type FilterLandingPageContentEditorProps = AdminZoneProps<'filter_landing_page.content.editor'>;

export function FilterLandingPageContentEditor({ landingPageId, slot, language, data, onChange }: FilterLandingPageContentEditorProps): ReactNode {
  return (
    <ZoneContentCanvas
      data={data}
      onChange={onChange}
      contentKey={`filter_landing_page:${landingPageId ?? 'new'}:${slot}:${language}`}
      language={language}
      resource={{ type: 'filter_landing_page', id: landingPageId }}
      keepLoadNormalization
    />
  );
}

/**
 * The zone renderer loads a contribution through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default FilterLandingPageContentEditor;
