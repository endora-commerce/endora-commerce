import { useCallback, type ReactNode } from 'react';
import { isUuidShape } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { useLookupNames } from '../lib/use-lookup-names.js';
import { LookupPicker, type LookupOption } from './LookupPicker.js';

export interface RecordFilterProps<T extends LookupOption> {
  id: string;
  /** The id the address filters by, or `null`. */
  value: string | null;
  /** The options for a search — the server decides what matches. Stable, or every render asks again. */
  load: (query: string) => Promise<T[]>;
  /** The record of one id, or `null` for one the reader may not see. Stable, like `load`. */
  read: (id: string) => Promise<LookupOption | null>;
  onChange: (option: T | null) => void;
  placeholder: string;
}

/**
 * One record the Tasks list is filtered by (issue #502), found by a search or
 * named from an address — a link, a saved view. A record the reader may not see
 * is *unavailable*, never named, and can still be cleared.
 */
export function RecordFilter<T extends LookupOption>(props: RecordFilterProps<T>): ReactNode {
  const t = useTranslation('tasks');
  const core = useTranslation('core');
  const { read, load } = props;
  // The server answers ids in lower case, whatever the address wrote them in.
  const id = props.value?.toLowerCase() ?? null;
  const known = id !== null && isUuidShape(id);
  const readNames = useCallback(
    async (ids: readonly string[]) => {
      const found = await Promise.all(ids.map((one) => read(one)));
      return ids.flatMap((one, index) => {
        const option = found[index];
        return option ? [{ id: one, name: option.label }] : [];
      });
    },
    [read],
  );
  const { names, learn } = useLookupNames(known ? [id] : [], readNames);
  const search = useCallback(
    async (query: string) => {
      const options = await load(query);
      learn(options.map((option) => ({ id: option.id, name: option.label })));
      return options;
    },
    [load, learn],
  );
  const label =
    id === null
      ? ''
      : known && !names.has(id)
        ? core('common.combobox.loading')
        : (names.get(id) ?? t('context.unavailable'));

  return (
    <LookupPicker<LookupOption>
      id={props.id}
      load={search}
      value={id === null ? null : { id, label }}
      onChange={(option): void => props.onChange(option as T | null)}
      placeholder={props.placeholder}
      emptyMessage={t('links.searchEmpty')}
      loadingMessage={t('links.searching')}
      errorMessage={t('filter.recordError')}
    />
  );
}
