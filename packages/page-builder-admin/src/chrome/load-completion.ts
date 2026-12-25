import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Config, PuckAction } from '@puckeditor/core';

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
 * Puck tells the resolver why it runs (`trigger`), so the filter wraps every
 * resolver of the config (`wrapConfig`) and notes the blocks being completed
 * on `load`. A report is a load completion only when it is a `replace` of such
 * a block (a `replaceRoot` for the document's own fields), and only before the
 * first edit. Anything else is an edit: undo and redo (`set`), a block dragged
 * in (`insert`), moved, reordered, duplicated or removed, a field or a text on
 * the canvas changed (`replace` / `replaceRoot` after a resolver ran for that
 * change, or of a block with no resolver at all). A resolver running for any
 * reason but `load` marks the canvas edited before its change lands, so a
 * completion that arrives after the first edit is never taken for one, and an
 * edit is never dropped. `canvasKey` is the canvas's React key: a remounted
 * canvas loads afresh.
 */
export interface LoadCompletionFilter {
  /** The config to hand Puck: every resolver reports why it ran. */
  wrapConfig: <C extends Config>(config: C) => C;
  /** Call from Puck's `onAction` with the action it applies. */
  noteAction: (action: PuckAction, appState?: unknown) => void;
  /** Call first in `onChange`: `true` when this report is the canvas completing its load. */
  isLoadCompletion: () => boolean;
  /** For a change the host applies itself (a template, another language): it is an edit. */
  markEdited: () => void;
}

type Resolver = (data: { props?: Record<string, unknown> }, params: { trigger?: string }) => unknown;

function completedNodeId(action: PuckAction): string | null {
  if (action.type === 'replaceRoot') return 'root';
  if (action.type !== 'replace') return null;
  const id = (action.data as { props?: { id?: unknown } } | undefined)?.props?.id;
  return typeof id === 'string' ? id : null;
}

export function useLoadCompletionFilter(canvasKey: string): LoadCompletionFilter {
  const loadReplacementRef = useRef(false);
  const editedRef = useRef(false);
  const loadingRef = useRef(new Set<string>());

  useEffect(() => {
    loadReplacementRef.current = false;
    editedRef.current = false;
    loadingRef.current = new Set();
  }, [canvasKey]);

  const markEdited = useCallback((): void => {
    editedRef.current = true;
    loadingRef.current.clear();
  }, []);

  const wrapConfig = useCallback(<C extends Config>(config: C): C => {
    const wrap = (resolve: Resolver | undefined, fallbackId: string | null): Resolver | undefined =>
      resolve === undefined
        ? undefined
        : (data, params) => {
            const id = typeof data.props?.['id'] === 'string' ? (data.props['id'] as string) : fallbackId;
            if (params.trigger === 'load') {
              if (!editedRef.current && id !== null) loadingRef.current.add(id);
            } else {
              markEdited();
            }
            return resolve(data, params);
          };
    const components = Object.fromEntries(
      Object.entries(config.components).map(([name, component]) => [
        name,
        { ...component, resolveData: wrap(component.resolveData as Resolver | undefined, null) },
      ]),
    );
    const root = config.root
      ? { ...config.root, resolveData: wrap(config.root.resolveData as Resolver | undefined, 'root') }
      : config.root;
    return { ...config, components, root } as C;
  }, [markEdited]);

  const noteAction = useCallback((action: PuckAction): void => {
    const id = completedNodeId(action);
    loadReplacementRef.current = !editedRef.current && id !== null && loadingRef.current.delete(id);
  }, []);
  const isLoadCompletion = useCallback((): boolean => {
    if (loadReplacementRef.current && !editedRef.current) return true;
    markEdited();
    return false;
  }, [markEdited]);
  return useMemo(
    () => ({ wrapConfig, noteAction, isLoadCompletion, markEdited }),
    [wrapConfig, noteAction, isLoadCompletion, markEdited],
  );
}

/**
 * The `onLoadNormalized` of an editor that compares its draft with the stored
 * document: there is nothing to keep. The canvas holds the completed document,
 * and the first edit reports it whole. One function, so the canvas's change
 * handler keeps its identity.
 */
export function ignoreLoadCompletion(): void {}
