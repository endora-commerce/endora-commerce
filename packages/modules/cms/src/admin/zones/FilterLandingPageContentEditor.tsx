import { useCallback, useState, type ReactNode } from 'react';
import type { Data } from '@puckeditor/core';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { PageBuilderEditor } from '../components/PageBuilderEditor.js';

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

/** A stored document, or the empty one the canvas opens on. */
function toDocument(data: unknown): Data {
  if (data && typeof data === 'object' && !Array.isArray(data)) return data as Data;
  return { root: { props: {} }, content: [] };
}

export function FilterLandingPageContentEditor({ landingPageId, slot, language, data, onChange }: FilterLandingPageContentEditorProps): ReactNode {
  const [document, setDocument] = useState<Data>(() => toDocument(data));
  // Stable for as long as the host's callback is: the canvas keys its own
  // change handler on this identity.
  const handleChange = useCallback(
    (next: Data): void => {
      setDocument(next);
      onChange(next);
    },
    [onChange],
  );
  return (
    <PageBuilderEditor
      data={document}
      onChange={handleChange}
      // What the canvas completes while it loads is not the operator's edit: the host is not told.
      onLoadNormalized={setDocument}
      // Puck seeds from `data` on mount only, so the key is what re-seeds the
      // canvas for another page, slot or language.
      contentKey={`filter_landing_page:${landingPageId ?? 'new'}:${slot}:${language}`}
      activeLanguage={language}
      resource={{ type: 'filter_landing_page', id: landingPageId }}
    />
  );
}

/**
 * The zone renderer loads a contribution through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default FilterLandingPageContentEditor;
