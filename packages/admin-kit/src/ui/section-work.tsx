import { createContext, useContext, useEffect, useId, type ReactNode } from 'react';

/**
 * How a part of a folding `EditorSection`'s content tells the section about its work — kept apart
 * from the section itself so that `save-session` can report without importing the section's
 * rendering (Card, icons).
 *
 * The report reaches the nearest folding section **above the component that reports**: a panel
 * must report from inside its own section — call `useSaveParticipant` in a child of the section,
 * or render `<EditorSectionWork>` inside it from the participant's status.
 */

/** What a part of a section's content says about its unsaved work. */
export type EditorSectionWorkState = 'clean' | 'dirty' | 'invalid';

export interface WorkReporter {
  report(id: string, state: EditorSectionWorkState): void;
}

export const WorkReporterContext = createContext<WorkReporter | null>(null);

/**
 * Tells the folding section around the caller whether its part holds unsaved (`dirty`) or
 * refused (`invalid`) work — `useSaveParticipant` does it for every participant. Nothing
 * outside a folding section.
 */
export function useEditorSectionWork(state: EditorSectionWorkState): void {
  const reporter = useContext(WorkReporterContext);
  const id = useId();
  useEffect(() => {
    reporter?.report(id, state);
  }, [reporter, id, state]);
  useEffect(() => () => reporter?.report(id, 'clean'), [reporter, id]);
}

export interface EditorSectionWorkProps {
  readonly dirty?: boolean;
  readonly invalid?: boolean;
}

/** `useEditorSectionWork` as an element, for a host section whose edits the host holds. */
export function EditorSectionWork({ dirty = false, invalid = false }: EditorSectionWorkProps): ReactNode {
  useEditorSectionWork(invalid ? 'invalid' : dirty ? 'dirty' : 'clean');
  return null;
}

/** The event `revealEditorSections` dispatches; a folding section opens on it. */
export const REVEAL_EVENT = 'editorsection:reveal';

/**
 * Opens every folded section around `target`, so it can take focus — call it before focusing a
 * control that may sit in a folded section (a refused field a Save summary points at).
 */
export function revealEditorSections(target: Element | null | undefined): void {
  target?.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true }));
}

