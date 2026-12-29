import { useEffect, useRef, useState } from 'react';

export interface EditorRead {
  /** `ready` once the screen holds what `missing` named; before that nothing of it may be edited or stored. */
  readonly state: 'loading' | 'ready' | 'failed';
  /** Why the read failed, while `state` is `failed`. */
  readonly error: string | null;
  readonly retry: () => void;
}

/**
 * Issue #3829 — reads what an editor or a settings form is to show, and says when it has it. One
 * drawn before the answer still holds what was shown before, and a save stores that under what was
 * chosen meanwhile.
 *
 * - `missing` names what the screen still has to read — the record, with the language or channel
 *   where each is read on its own — and is `null` once the screen holds it. Derive it from what is
 *   held against what is chosen, so that it holds in the very render that changes the choice.
 * - `apply` puts the answer on the screen. Only the answer of the last choice is applied.
 */
export function useEditorRead<T>(missing: string | null, read: () => Promise<T>, apply: (answer: T) => void): EditorRead {
  const latest = useRef({ read, apply });
  latest.current = { read, apply };
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ missing: string; message: string } | null>(null);

  useEffect(() => {
    setFailure(null);
    if (missing === null) return undefined;
    let live = true;
    latest.current.read().then(
      (answer) => {
        if (live) latest.current.apply(answer);
      },
      (err: unknown) => {
        if (live) setFailure({ missing, message: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [missing, attempt]);

  const failed = missing !== null && failure?.missing === missing;
  return {
    state: missing === null ? 'ready' : failed ? 'failed' : 'loading',
    error: failed ? failure.message : null,
    retry: () => setAttempt((n) => n + 1),
  };
}
