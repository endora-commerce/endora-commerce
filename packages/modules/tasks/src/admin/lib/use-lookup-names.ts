import { useCallback, useEffect, useState } from 'react';

/** How long after a failed read of the names it is made again; doubled each time, up to a minute. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;

export interface LookupNames {
  /** Names by id; `null` for an id the server left out. An id not yet answered is not here. */
  names: ReadonlyMap<string, string | null>;
  /** Names met another way — in a search — so they are not asked for. */
  learn: (known: readonly { id: string; name: string }[]) => void;
}

/**
 * The names of ids a filter found in the address rather than in its own search
 * (issue #502). `read` is asked for those among `ids` that have none yet; a read
 * that fails is no answer — nobody is unknown for it — and is made again.
 */
export function useLookupNames(
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<readonly { id: string; name: string }[]>,
): LookupNames {
  const [names, setNames] = useState<ReadonlyMap<string, string | null>>(new Map());
  /** How many times in a row the names could not be read. */
  const [failures, setFailures] = useState(0);

  const add = useCallback((known: readonly { id: string; name: string }[], asked: readonly string[] = []): void => {
    setNames((before) => {
      const next = new Map(before);
      for (const id of asked) next.set(id, null);
      for (const one of known) next.set(one.id, one.name);
      return next;
    });
  }, []);

  const missing = ids.filter((id) => !names.has(id)).join(',');
  useEffect(() => {
    if (missing === '') return undefined;
    const asked = missing.split(',');
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    read(asked)
      .then((known) => {
        if (!current) return;
        add(known, asked);
        setFailures(0);
      })
      .catch(() => {
        if (!current) return;
        retry = setTimeout(() => setFailures((before) => before + 1), Math.min(RETRY_MS * 2 ** failures, RETRY_MAX_MS));
      });
    return (): void => {
      current = false;
      clearTimeout(retry);
    };
  }, [missing, read, add, failures]);

  return { names, learn: add };
}
