import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncedValue } from './useDebouncedValue.js';

/** What a picker asks its list for: nothing (the first page), a search, or the records with these ids. */
export interface LookupRequest {
  search?: string;
  ids?: readonly string[];
}

export interface UseLookupOptionsOptions<T> {
  load: (request: LookupRequest) => Promise<readonly T[]>;
  /** The values already chosen. The ones the list does not hold are asked for by id. */
  chosen: readonly string[];
  /** `false` asks for nothing yet. */
  enabled?: boolean;
}

export interface LookupOptions<T> {
  /** Every option an answer has brought so far, in the order they came. */
  options: readonly T[];
  /** The first page is here. */
  loaded: boolean;
  /** Why the first page did not arrive. */
  error: unknown;
  /** Chosen values that are neither an option nor known to be absent: the answer is not here, or it failed. */
  unresolved: ReadonlySet<string>;
  /** Searches the whole list, once the typing pauses. */
  search: (query: string) => void;
  /** Where the last search stands; `idle` for an empty one. */
  searchState: 'idle' | 'searching' | 'failed';
}

/** How many ids one request names. */
const IDS_PER_REQUEST = 100;

/**
 * The options of a picker whose list is longer than one page (issue #3754): the first page, what a
 * search on the server finds, and the chosen values by id. An answer adds to the options and takes
 * none away, so a chosen value keeps its name while the reader searches for another.
 */
export function useLookupOptions<T extends { readonly value: string }>({
  load,
  chosen,
  enabled = true,
}: UseLookupOptionsOptions<T>): LookupOptions<T> {
  const [found, setFound] = useState<ReadonlyMap<string, T>>(() => new Map());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [settled, setSettled] = useState({ query: '', failed: false });
  const settledTyping = useDebouncedValue(query);
  const askedFirst = useRef(false);
  const askedIds = useRef(new Set<string>());
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const add = useCallback((rows: readonly T[]): void => {
    setFound((current) => {
      const next = new Map(current);
      for (const row of rows) if (!next.has(row.value)) next.set(row.value, row);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!enabled || askedFirst.current) return;
    askedFirst.current = true;
    loadRef.current({}).then(
      (rows) => {
        add(rows);
        setLoaded(true);
      },
      (reason: unknown) => setError(reason ?? new Error('The list did not load.')),
    );
  }, [enabled, add]);

  useEffect(() => {
    if (settledTyping === '') {
      setSettled({ query: '', failed: false });
      return;
    }
    let current = true;
    loadRef.current({ search: settledTyping }).then(
      (rows) => {
        add(rows);
        if (current) setSettled({ query: settledTyping, failed: false });
      },
      () => {
        if (current) setSettled({ query: settledTyping, failed: true });
      },
    );
    return (): void => {
      current = false;
    };
  }, [settledTyping, add]);

  const chosenKey = chosen.join('\n');
  useEffect(() => {
    if (!loaded) return;
    const missing = [...new Set(chosenKey.split('\n'))].filter(
      (id) => id !== '' && !found.has(id) && !askedIds.current.has(id),
    );
    for (let start = 0; start < missing.length; start += IDS_PER_REQUEST) {
      const ids = missing.slice(start, start + IDS_PER_REQUEST);
      for (const id of ids) askedIds.current.add(id);
      loadRef.current({ ids }).then(
        (rows) => {
          add(rows);
          setAnswered((current) => new Set([...current, ...ids]));
        },
        () => undefined,
      );
    }
  }, [loaded, chosenKey, found, add]);

  const options = useMemo(() => [...found.values()], [found]);
  const unresolved = useMemo(
    () => new Set(chosenKey.split('\n').filter((id) => id !== '' && !found.has(id) && !answered.has(id))),
    [chosenKey, found, answered],
  );
  const search = useCallback((next: string): void => setQuery(next.trim()), []);
  const searchState = query === '' ? 'idle' : settled.query !== query ? 'searching' : settled.failed ? 'failed' : 'idle';
  return { options, loaded, error, unresolved, search, searchState };
}
