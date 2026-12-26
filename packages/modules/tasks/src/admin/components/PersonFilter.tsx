import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TaskPerson } from '@endora-commerce/contracts';
import { Combobox, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { normalize } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { tasksApi } from '../api.js';

const SEARCH_DEBOUNCE_MS = 250;
/** How many people the server names in one answer (`TaskPersonLookupQuerySchema`). */
const NAMES_LIMIT = 20;
/** The row that says the people could not be read; never chosen. */
const FAILED = 'failed';

export interface PersonFilterProps {
  id: string;
  ariaLabel?: string;
  /** Shown while nobody is chosen: "Any assignee". */
  anyLabel: string;
  /** The choices that are not a person — *Me*, *Unassigned* — first in the list. */
  fixed: readonly { value: string; label: string }[];
  /** What the address carries: fixed values and administrator ids. A link or a saved view may carry several. */
  value: readonly string[];
  onChange: (next: string | null) => void;
  className?: string;
}

/**
 * Filtering Tasks by a person (issue #502): the fixed choices, then the
 * assignees and Creators of the Tasks the reader may see, searched by name
 * (`GET /tasks/lookups/people`, `tasks:read`).
 *
 * One person is chosen here. An address that names several is shown with all
 * their names, and choosing somebody replaces them.
 */
export function PersonFilter(props: PersonFilterProps): ReactNode {
  const t = useTranslation('tasks');
  const core = useTranslation('core');
  const { fixed, value } = props;
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<TaskPerson[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Names by id; `null` for an id the server does not name. */
  const [names, setNames] = useState<ReadonlyMap<string, string | null>>(new Map());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sequence = useRef(0);

  // A search abandoned by unmounting writes into nothing.
  useEffect(
    () => (): void => {
      clearTimeout(timer.current);
      sequence.current += 1;
    },
    [],
  );

  const learn = useCallback((people: readonly TaskPerson[], asked: readonly string[] = []): void => {
    setNames((known) => {
      const next = new Map(known);
      for (const id of asked) next.set(id, null);
      for (const person of people) next.set(person.id, person.name);
      return next;
    });
  }, []);

  // Whom the address names, but this control has not met: asked by id.
  const missing = value
    .filter((item) => !fixed.some((choice) => choice.value === item) && !names.has(item))
    .slice(0, NAMES_LIMIT)
    .join(',');
  useEffect(() => {
    if (missing === '') return undefined;
    const ids = missing.split(',');
    let current = true;
    void tasksApi
      .people({ ids })
      .catch(() => [])
      .then((people) => {
        if (current) learn(people, ids);
      });
    return (): void => {
      current = false;
    };
  }, [missing, learn]);

  const search = (next: string): void => {
    setQuery(next);
    clearTimeout(timer.current);
    const current = ++sequence.current;
    setLoading(true);
    timer.current = setTimeout(() => {
      tasksApi
        .people({ q: next })
        .then((people) => {
          if (current !== sequence.current) return;
          learn(people);
          setFound(people);
          setFailed(false);
        })
        .catch(() => {
          if (current !== sequence.current) return;
          setFound([]);
          setFailed(true);
        })
        .finally(() => {
          if (current === sequence.current) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
  };

  const options = useMemo<ComboboxOption<string>[]>(() => {
    const needle = normalize(query);
    return [
      ...fixed.filter((choice) => normalize(choice.label).includes(needle)),
      ...found.map((person) => ({ value: person.id, label: person.name })),
      ...(failed ? [{ value: FAILED, label: t('filter.personError'), disabled: true }] : []),
    ];
  }, [fixed, found, failed, query, t]);

  const label = value
    .map((item) => {
      const choice = fixed.find((candidate) => candidate.value === item);
      if (choice) return choice.label;
      if (!names.has(item)) return core('common.combobox.loading');
      return names.get(item) ?? t('filter.personUnknown');
    })
    .join(', ');

  return (
    <Combobox<string>
      id={props.id}
      options={options}
      value={value.length > 0 ? value.join(',') : null}
      selectedLabel={label}
      onChange={props.onChange}
      onSearchChange={search}
      manualFilter
      loading={loading}
      placeholder={props.anyLabel}
      emptyMessage={t('filter.personNoMatch')}
      {...(props.ariaLabel ? { ariaLabel: props.ariaLabel } : {})}
      {...(props.className ? { className: props.className } : {})}
    />
  );
}
