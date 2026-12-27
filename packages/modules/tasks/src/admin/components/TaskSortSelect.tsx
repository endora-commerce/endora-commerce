import type { ReactNode } from 'react';
import { TASK_LIST_SORTS } from '@endora-commerce/contracts';
import { Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { withSort, type TaskSort } from '../lib/task-filters.js';

/** Each sort in the directions a person reads it in first. */
const SORT_OPTIONS = TASK_LIST_SORTS.flatMap((sort) =>
  sort === 'created' || sort === 'updated'
    ? [`${sort}:desc`, `${sort}:asc`]
    : [`${sort}:asc`, `${sort}:desc`],
);

/**
 * *Sort by*, beside the filters of both Task lists. The column headers sort
 * too, but a phone shows cards, which have none, and when a Task was created or
 * last changed has no column (issue #502).
 */
export function TaskSortSelect(props: {
  id: string;
  sort: TaskSort;
  params: URLSearchParams;
  onChange: (next: URLSearchParams) => void;
}): ReactNode {
  const t = useTranslation('tasks');
  return (
    <Select
      id={props.id}
      aria-label={t('list.sort.label')}
      className="w-auto max-w-full"
      value={`${props.sort.sort}:${props.sort.dir}`}
      onChange={(event): void => {
        const [key = '', dir] = event.target.value.split(':');
        props.onChange(withSort(props.params, { key, dir: dir === 'asc' ? 'asc' : 'desc' }));
      }}
    >
      {SORT_OPTIONS.map((option) => (
        <option key={option} value={option}>
          {t(`list.sort.${option.replace(':', '.')}`)}
        </option>
      ))}
    </Select>
  );
}
