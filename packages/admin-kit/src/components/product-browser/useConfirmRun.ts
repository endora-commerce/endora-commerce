import { useEffect, useRef, useState } from 'react';

/** Where the product browser's confirm stands: idle, waiting on the host, or failed with the items to retry. */
export type ConfirmRunState<T> =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'failed'; error: unknown; items: T[] };

export interface ConfirmRun<T> {
  state: ConfirmRunState<T>;
  pending: boolean;
  /** Hands `items` to the host: a promise makes it pending, a rejection or a throw `failed`. */
  run: (items: T[]) => void;
}

/**
 * The product browser's confirm (feature 145, FR-010): a host that returns nothing appends
 * locally; one that returns a promise is a server write, pending until it settles, and a
 * rejection keeps the items for **Retry**. Internal to `ProductBrowserDialog`.
 */
export function useConfirmRun<T>(onConfirm: (items: T[]) => void | Promise<void>): ConfirmRun<T> {
  const [state, setState] = useState<ConfirmRunState<T>>({ kind: 'idle' });
  // Set in setup as well as cleared in cleanup: StrictMode's dev double-mount runs
  // the cleanup once before the setup runs again, and a ref only cleared would stay
  // `false` for the life of the session and drop every confirm result.
  const aliveRef = useRef(false);
  useEffect(() => {
    aliveRef.current = true;
    return (): void => {
      aliveRef.current = false;
    };
  }, []);

  const run = (items: T[]): void => {
    let result: void | Promise<void>;
    try {
      result = onConfirm(items);
    } catch (error) {
      setState({ kind: 'failed', error, items });
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      setState({ kind: 'pending' });
      (result as Promise<void>).then(
        () => {
          if (aliveRef.current) setState({ kind: 'idle' });
        },
        (error: unknown) => {
          if (aliveRef.current) setState({ kind: 'failed', error, items });
        },
      );
    }
  };

  return { state, pending: state.kind === 'pending', run };
}
