import { useMemo, useState, type ReactNode } from 'react';
import { SavedViewsControl, type SavedViewState } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { fromSavedView, toSavedFilters, type TaskSort } from './task-filters.js';
import type { TaskVocabulary } from './use-task-vocabulary.js';

export interface TaskViewsOptions {
  /** The screen's own views: the server keeps those of *Tasks* and of *My Tasks* apart. */
  readonly endpoint: string;
  /** Prefix of the notice's id, one per screen. */
  readonly idPrefix: string;
  readonly params: URLSearchParams;
  readonly sort: TaskSort;
  readonly vocabulary: TaskVocabulary;
  readonly onChange: (next: URLSearchParams) => void;
  /** Filters the screen sets itself: never saved in a view, nor taken from one. */
  readonly implied?: readonly string[];
}

const NONE: readonly string[] = [];

/**
 * A task screen's saved views (165 FR-021; *My Tasks*, issue #502): the control
 * for its toolbar, and the messages to show above the filters. A view stores
 * the filters and the list's sort; a value it names that no longer exists is
 * left out, and the notice says how many were.
 */
export function useTaskViews(options: TaskViewsOptions): { readonly control: ReactNode; readonly messages: ReactNode } {
  const { endpoint, idPrefix, params, sort, vocabulary, onChange, implied = NONE } = options;
  const t = useTranslation('tasks');
  const [error, setError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);

  const current = useMemo<SavedViewState>(() => {
    const own = new URLSearchParams(params);
    for (const key of implied) own.delete(key);
    return {
      filters: toSavedFilters(own),
      sort: params.has('sort') ? { field: sort.sort, dir: sort.dir } : null,
      visibleColumns: null,
    };
  }, [params, sort.sort, sort.dir, implied]);

  const apply = (state: SavedViewState): void => {
    const { params: next, dropped } = fromSavedView(state.filters, state.sort ?? null, {
      statuses: vocabulary.workflow ? new Set(vocabulary.workflow.statuses.map((status) => status.code)) : null,
      priorities: vocabulary.priorities ? new Set(vocabulary.priorities.map((priority) => priority.code)) : null,
      tags: vocabulary.tags ? new Set(vocabulary.tags.map((tag) => tag.id)) : null,
    });
    for (const key of implied) next.delete(key);
    setStaleNotice(dropped > 0 ? t('views.stale', { count: dropped }) : null);
    onChange(next);
  };

  return {
    control: <SavedViewsControl endpoint={endpoint} current={current} onApply={apply} onError={setError} />,
    messages: (
      <>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {/* Mounted before it has text, so the notice is announced (WCAG 4.1.3). */}
        <p id={`${idPrefix}-views-notice`} role="status" className={staleNotice ? 'text-sm text-muted-foreground' : 'sr-only'}>
          {staleNotice ?? ''}
        </p>
      </>
    ),
  };
}
