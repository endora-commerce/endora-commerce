import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { PuckAction } from '@puckeditor/core';

/**
 * Tells Puck completing a document while it loads from an operator's edit
 * (issue #3034, the defect of #2961 in the canvases that are not the CMS one).
 *
 * Puck runs each block's `resolveData` once on mount — the e-mail logo takes
 * the branding's address, a table pads its rows, an invoice image takes the
 * library's address — and reports the completed document through `onChange`
 * as if it were an edit. A host that compares its draft with the stored
 * document then shows unsaved changes nobody made.
 *
 * Such a completion is a `replace` while no block is selected, before anything
 * was edited. An edit of a block's field replaces the block that **is**
 * selected, an edit of the document's own fields is a `replaceRoot`, and after
 * the first edit every report counts as one, so an edit is never taken for a
 * completion. `canvasKey` is the canvas's React key: a remounted canvas loads
 * afresh.
 */
export interface LoadCompletionFilter {
  /** Call from Puck's `onAction` with the action and the state it applies to. */
  noteAction: (action: PuckAction, appState: { ui: { itemSelector?: unknown } }) => void;
  /** Call first in `onChange`: `true` when this report is the canvas completing its load. */
  isLoadCompletion: () => boolean;
  /** For a change the host applies itself (a template, another language): it is an edit. */
  markEdited: () => void;
}

export function useLoadCompletionFilter(canvasKey: string): LoadCompletionFilter {
  const loadReplacementRef = useRef(false);
  const editedRef = useRef(false);

  useEffect(() => {
    loadReplacementRef.current = false;
    editedRef.current = false;
  }, [canvasKey]);

  const noteAction = useCallback((action: PuckAction, appState: { ui: { itemSelector?: unknown } }): void => {
    loadReplacementRef.current = action.type === 'replace' && (appState.ui.itemSelector ?? null) === null;
  }, []);
  const isLoadCompletion = useCallback((): boolean => {
    if (loadReplacementRef.current && !editedRef.current) return true;
    editedRef.current = true;
    return false;
  }, []);
  const markEdited = useCallback((): void => {
    editedRef.current = true;
  }, []);
  return useMemo(() => ({ noteAction, isLoadCompletion, markEdited }), [noteAction, isLoadCompletion, markEdited]);
}

/**
 * The `onLoadNormalized` of an editor that compares its draft with the stored
 * document: there is nothing to keep. The canvas holds the completed document,
 * and the first edit reports it whole. One function, so the canvas's change
 * handler keeps its identity.
 */
export function ignoreLoadCompletion(): void {}
