import { useCallback, useEffect, useMemo, useRef } from 'react';

/**
 * What a field says once it is left must not move the page under a mouse button that is still
 * down. The press itself takes the focus away; a line that appears at that moment pushes the
 * pressed button aside, the release lands on another element, and the browser sends no click.
 *
 * `watch` goes on the field's focus. `afterPress` runs its callback at once, or, while a press is
 * under way, after the release and the click that comes with it.
 */
export function useAfterPress(): { watch: () => void; afterPress: (run: () => void) => void } {
  const pressed = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  const stop = useRef<(() => void) | null>(null);
  /** The press that left one field entered another of the same owner: go on watching. */
  const again = useRef(false);

  const watch = useCallback((): void => {
    again.current = true;
    if (stop.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const down = (): void => {
      pressed.current = true;
    };
    const release = (): void => {
      pressed.current = false;
      if (waiting.current === null) return;
      // The click follows the release at once; the page may move after it.
      timer = setTimeout(() => {
        const run = waiting.current;
        waiting.current = null;
        if (!again.current) end();
        run?.();
      }, 0);
    };
    const end = (): void => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', down, true);
      for (const name of ['mouseup', 'dragend', 'keydown']) document.removeEventListener(name, release, true);
      window.removeEventListener('blur', release);
      stop.current = null;
    };
    document.addEventListener('mousedown', down, true);
    // A release outside the window is not reported; the next key or the lost window ends the wait too.
    for (const name of ['mouseup', 'dragend', 'keydown']) document.addEventListener(name, release, true);
    window.addEventListener('blur', release);
    stop.current = end;
  }, []);

  const afterPress = useCallback((run: () => void): void => {
    again.current = false;
    if (pressed.current && stop.current) {
      waiting.current = run;
      return;
    }
    stop.current?.();
    run();
  }, []);

  useEffect(
    () => () => {
      waiting.current = null;
      pressed.current = false;
      stop.current?.();
    },
    [],
  );
  return useMemo(() => ({ watch, afterPress }), [watch, afterPress]);
}
