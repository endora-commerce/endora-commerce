import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TaskPersonLookupQuerySchema, type TaskPerson } from '@endora-commerce/contracts';
import { Combobox, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { normalize } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { tasksApi } from '../api.js';
import { useLookupNames } from '../lib/use-lookup-names.js';

const SEARCH_DEBOUNCE_MS = 250;
/** How many people the server names in one answer (`TaskPersonLookupQuerySchema`). */
const NAMES_LIMIT = 20;
const readNames = (ids: readonly string[]): Promise<TaskPerson[]> => tasksApi.people({ ids });

/** An id as the server would take it; one malformed id makes it refuse the whole request. */
const isId = (item: string): boolean => TaskPersonLookupQuerySchema.safeParse({ id: item }).success;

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
  const { fixed } = props;
  // The server answers ids in lower case, whatever the address wrote them in.
  const value = props.value.map((item) => item.toLowerCase());
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<TaskPerson[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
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

  // Whom the address names, but this control has not met: asked by id.
  const { names, learn } = useLookupNames(
    value.filter((item) => !fixed.some((choice) => choice.value === item) && isId(item)).slice(0, NAMES_LIMIT),
    readNames,
  );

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
    ];
  }, [fixed, found, query]);

  const label = value
    .map((item) => {
      const choice = fixed.find((candidate) => candidate.value === item);
      if (choice) return choice.label;
      if (!isId(item)) return t('filter.personUnknown');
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
      errorMessage={failed ? t('filter.personError') : undefined}
      {...(props.ariaLabel ? { ariaLabel: props.ariaLabel } : {})}
      {...(props.className ? { className: props.className } : {})}
    />
  );
}
