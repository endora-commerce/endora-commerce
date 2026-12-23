import { useCallback, useState, type ReactNode } from 'react';
import type { Data } from '@puckeditor/core';
import { PageBuilderEditor } from './PageBuilderEditor.js';

/**
 * The Page Builder canvas on a screen another module owns, as this module's zone contributions mount
 * it: the zone's document in, every edit out. It keeps the document in state because the canvas is
 * handed its own edits back, and it **never saves**: the host holds the draft and does the saving.
 */
export interface ZoneContentCanvasProps {
  /** The stored document as the zone hands it over; anything else opens an empty canvas. */
  readonly data: unknown;
  readonly onChange: (data: unknown) => void;
  /** The canvas is seeded from `data` on mount only: a new key re-seeds it for another record or language. */
  readonly contentKey: string;
  /** The document's language: the canvas offers Translate for it (feature 151). */
  readonly language: string;
  readonly resource: { type: string; id: string | null };
  /**
   * What the canvas completes in the document while it loads is not the operator's edit. `true` keeps
   * it from the host; otherwise the host hears it as an edit.
   */
  readonly keepLoadNormalization?: boolean;
}

function toDocument(data: unknown): Data {
  if (data && typeof data === 'object' && !Array.isArray(data)) return data as Data;
  return { root: { props: {} }, content: [] };
}

export function ZoneContentCanvas({ data, onChange, contentKey, language, resource, keepLoadNormalization = false }: ZoneContentCanvasProps): ReactNode {
  const [document, setDocument] = useState<Data>(() => toDocument(data));
  // Stable for as long as the host's callback is: the canvas keys its own change handler on it.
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
      {...(keepLoadNormalization ? { onLoadNormalized: setDocument } : {})}
      contentKey={contentKey}
      activeLanguage={language}
      resource={resource}
    />
  );
}
