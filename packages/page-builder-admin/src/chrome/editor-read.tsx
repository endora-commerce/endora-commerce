import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Button, Skeleton } from '@endora-commerce/admin-kit/ui';

export interface EditorRead {
  /** `ready` once the screen holds what `missing` named; before that nothing of it may be edited or stored. */
  readonly state: 'loading' | 'ready' | 'failed';
  /** Why the read failed, while `state` is `failed`. */
  readonly error: string | null;
  readonly retry: () => void;
}

/**
 * Issue #3829 — reads what an editor is to show, and says when it has it. A canvas takes its
 * document when it mounts, so one drawn before the answer keeps the document shown before, and a
 * save stores that under what was chosen meanwhile.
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

/** What stands in a canvas's place until its document is there. The screen itself shows `read.error`. */
export function CanvasPlaceholder({ read }: { read: EditorRead }): ReactElement {
  const t = useTranslation('core');
  return (
    <div role="status" aria-busy={read.state === 'loading'}>
      {read.state === 'failed' ? (
        <Button type="button" variant="outline" onClick={read.retry}>
          {t('common.action.retry')}
        </Button>
      ) : (
        <>
          <p className="mb-2 text-sm text-muted-foreground">{t('common.state.loading')}</p>
          <Skeleton className="h-96 w-full" />
        </>
      )}
    </div>
  );
}
