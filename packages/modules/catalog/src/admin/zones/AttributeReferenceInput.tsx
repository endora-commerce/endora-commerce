import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react';
import {
  apiAttributeTypeOf,
  REFERENCE_LIST_MAX_ENTRIES,
  type AdminZoneProps,
  type AttributeValueType,
} from '@endora-commerce/contracts';
import { ReorderAnnouncer, useReorderList, type ReorderLabels } from '@endora-commerce/admin-kit/components';
import { AppLanguageContext, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { Button, Input } from '@endora-commerce/admin-kit/ui';
import { foldForSearch } from '../lib/attribute-list.js';
import { pickLocalized } from '../lib/scope-overview.js';

/**
 * `catalog`'s contribution to `settings.setting.input`
 * (`specs/208-quote-line-editing/` Q-11, Q-17; contracts/catalog.md §4): the
 * picker of a reference setting whose source is `catalog.attribute`. Values are
 * attribute **keys**; the operator only ever sees labels.
 *
 * - `multiple`: an ordered list, reordered by drag, by the keyboard handle or by
 *   Up/Down (whose names say the position), removable; an attribute already
 *   chosen is not offered, and nothing more is offered at the shape limit.
 * - single with `referenceFilter: 'single_select'`: only single-select
 *   attributes (API type `select`, stored `enum` or `select`) are offered, and
 *   *Clear* sends `''`.
 * - A stored key that does not resolve — or, single-select asked, resolves to
 *   another type — stays in its place as *Unavailable attribute* until removed.
 *   That is said only once the attributes have loaded: before, a row is
 *   loading; if they cannot be read, a row's name is unavailable and the list
 *   offers a retry. Neither state lets a row be moved or removed.
 * - Adding returns focus to the search and says where the attribute went;
 *   removing moves focus to the next row's Remove (else the previous one's,
 *   else the search) and says what went.
 *
 * It reports through `onChange` and never saves (the host does). Read-only, it
 * is a plain list of labels. Labels and keys are text, never markup. What the
 * chosen attributes mean is the owning setting's to say, not this picker's.
 */

interface AttributeRow {
  readonly key: string;
  readonly label: Record<string, string>;
  readonly labelDefault: string;
  readonly valueType: AttributeValueType;
  readonly displayAsSlider: boolean;
}

interface Entry {
  /** The stored key; used as the row id, never rendered. */
  readonly key: string;
  /** The attribute it resolves to, or `null` when it is unavailable. */
  readonly attribute: AttributeRow | null;
}

type Registry =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly attributes: readonly AttributeRow[] };

/** Results shown under the search at once; the search narrows the rest. */
const RESULT_LIMIT = 20;

const isSingleSelect = (attribute: AttributeRow): boolean =>
  apiAttributeTypeOf(attribute.valueType, attribute.displayAsSlider) === 'select';

export default function AttributeReferenceInput(props: AdminZoneProps<'settings.setting.input'>): ReactNode {
  const { multiple, value, onChange, readOnly, referenceFilter, describedById } = props;
  const t = useTranslation('catalog');
  const language = useContext(AppLanguageContext)?.language ?? 'en';
  const searchId = useId();
  const instructionsId = useId();
  const [registry, setRegistry] = useState<Registry>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const searchRef = useRef<HTMLInputElement | null>(null);
  const removeRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<{ readonly kind: 'search' } | { readonly kind: 'removed'; readonly index: number } | null>(
    null,
  );

  useEffect(() => {
    let live = true;
    setRegistry({ state: 'loading' });
    apiClient
      .get<{ data: AttributeRow[] }>('/api/v1/admin/catalog/attributes')
      .then((res) => {
        if (live) setRegistry({ state: 'ready', attributes: res.data });
      })
      .catch(() => {
        if (live) setRegistry({ state: 'failed' });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  const loaded = registry.state === 'ready';
  const attributes = registry.state === 'ready' ? registry.attributes : null;
  const singleSelectOnly = !multiple && referenceFilter === 'single_select';
  const byKey = useMemo(() => new Map((attributes ?? []).map((a) => [a.key, a])), [attributes]);
  const usable = (attribute: AttributeRow | undefined): AttributeRow | null =>
    attribute === undefined || (singleSelectOnly && !isSingleSelect(attribute)) ? null : attribute;

  const keys: readonly string[] = multiple
    ? Array.isArray(value)
      ? value
      : []
    : typeof value === 'string' && value !== ''
      ? [value]
      : [];
  const entries: Entry[] = keys.map((key) => ({ key, attribute: usable(byKey.get(key)) }));
  const labelOf = (attribute: AttributeRow): string =>
    pickLocalized(attribute.label, language) || attribute.labelDefault;
  const nameOf = (entry: Entry): string =>
    !loaded
      ? t(registry.state === 'failed' ? 'settingsAttributeInput.nameUnavailable' : 'settingsAttributeInput.loadingEntry')
      : entry.attribute
        ? labelOf(entry.attribute)
        : t('settingsAttributeInput.unavailable');

  const reportKeys = (next: readonly string[]): void => {
    if (readOnly) return;
    onChange(multiple ? next : (next[0] ?? ''));
  };

  const reorderLabels = useMemo<ReorderLabels>(
    () => ({
      grabbed: (c) => t('settingsAttributeInput.reorder.grabbed', { ...c }),
      moving: (c) => t('settingsAttributeInput.reorder.moving', { ...c }),
      dropped: (c) => t('settingsAttributeInput.reorder.dropped', { ...c }),
      cancelled: (c) => t('settingsAttributeInput.reorder.cancelled', { ...c }),
      moved: (c) => t('settingsAttributeInput.moved', { ...c }),
      atStart: (c) => t('settingsAttributeInput.atStart', { ...c }),
      atEnd: (c) => t('settingsAttributeInput.atEnd', { ...c }),
      handle: (c) => t('settingsAttributeInput.reorder.handle', { ...c }),
      roleDescription: t('settingsAttributeInput.reorder.roleDescription'),
    }),
    [t],
  );
  const reorder = useReorderList<Entry>({
    items: entries,
    getId: (entry) => entry.key,
    getLabel: nameOf,
    onReorder: (next) => reportKeys(next.map((entry) => entry.key)),
    labels: reorderLabels,
    disabled: readOnly || !multiple || !loaded,
    instructionsId,
  });

  // The live region carries one sentence: the reorder hook's, or this picker's
  // own about an add or a remove, whichever came last.
  useEffect(() => {
    if (reorder.announcement !== '') setNotice('');
  }, [reorder.announcement]);

  // Focus follows an add or a remove once the host has rendered the new value.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    if (target.kind === 'removed') {
      const next = entries[target.index] ?? entries[target.index - 1];
      const button = next ? removeRefs.current.get(next.key) : undefined;
      if (button) {
        button.focus();
        return;
      }
    }
    searchRef.current?.focus();
  });

  const add = (attribute: AttributeRow): void => {
    const next = multiple ? [...keys, attribute.key] : [attribute.key];
    reportKeys(next);
    setQuery('');
    setNotice(
      t('settingsAttributeInput.added', { name: labelOf(attribute), position: next.length, total: next.length }),
    );
    pendingFocus.current = { kind: 'search' };
  };

  const remove = (entry: Entry, index: number): void => {
    reportKeys(keys.filter((key) => key !== entry.key));
    setNotice(t('settingsAttributeInput.removed', { name: nameOf(entry) }));
    pendingFocus.current = multiple ? { kind: 'removed', index } : { kind: 'search' };
  };

  const setRemoveRef = useCallback(
    (key: string) =>
      (element: HTMLButtonElement | null): void => {
        if (element) removeRefs.current.set(key, element);
        else removeRefs.current.delete(key);
      },
    [],
  );

  const chosen = new Set(keys);
  const full = multiple && keys.length >= REFERENCE_LIST_MAX_ENTRIES;
  const needle = foldForSearch(query);
  const offered = (attributes ?? [])
    .filter((attribute) => !chosen.has(attribute.key))
    .filter((attribute) => !singleSelectOnly || isSingleSelect(attribute))
    .filter(
      (attribute) =>
        needle === '' ||
        [attribute.key, attribute.labelDefault, ...Object.values(attribute.label)].some((text) =>
          foldForSearch(text).includes(needle),
        ),
    )
    .sort((a, b) => labelOf(a).localeCompare(labelOf(b), language));

  const entryLabel = (entry: Entry): ReactNode => {
    if (!loaded) return <span className="text-muted-foreground">{nameOf(entry)}</span>;
    if (entry.attribute) return labelOf(entry.attribute);
    return (
      <span
        title={t('settingsAttributeInput.unavailableTitle')}
        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-900"
      >
        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {t('settingsAttributeInput.unavailable')}
      </span>
    );
  };

  if (readOnly) {
    if (entries.length === 0) return <p className="text-sm">{t('settingsAttributeInput.none')}</p>;
    return (
      <ol
        aria-label={t('settingsAttributeInput.chosen')}
        aria-describedby={describedById}
        className="list-decimal space-y-0.5 pl-5 text-sm"
      >
        {entries.map((entry) => (
          <li key={entry.key}>{entryLabel(entry)}</li>
        ))}
      </ol>
    );
  }

  const moveBy = (entry: Entry, delta: -1 | 1, atEdge: boolean): void => {
    // At the end of the list the button stays focusable and does nothing.
    if (!atEdge) reorder.moveBy(entry.key, delta);
  };

  return (
    <div className="space-y-3">
      <ReorderAnnouncer
        message={notice || reorder.announcement}
        instructions={t('settingsAttributeInput.reorder.instructions')}
        instructionsId={instructionsId}
      />
      {entries.length > 0 ? (
        <ol aria-label={t('settingsAttributeInput.chosen')} className="divide-y rounded-md border">
          {entries.map((entry, index) => {
            const name = nameOf(entry);
            const position = { name, position: index + 1, total: entries.length };
            const first = index === 0;
            const last = index === entries.length - 1;
            return (
              <li
                key={entry.key}
                {...(multiple && loaded ? reorder.getItemProps(entry, index) : {})}
                aria-busy={registry.state === 'loading' ? true : undefined}
                className="flex items-center gap-2 px-2 py-1 text-sm"
              >
                {multiple && loaded ? (
                  <button
                    {...reorder.getHandleProps(entry, index)}
                    className="inline-flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
                  >
                    <GripVertical aria-hidden="true" className="h-4 w-4" />
                  </button>
                ) : null}
                <span className="min-w-0 flex-1 break-words">{entryLabel(entry)}</span>
                {multiple ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!loaded}
                      aria-disabled={loaded && first ? true : undefined}
                      aria-label={t('settingsAttributeInput.moveUp', position)}
                      onClick={() => moveBy(entry, -1, first)}
                    >
                      <ArrowUp aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!loaded}
                      aria-disabled={loaded && last ? true : undefined}
                      aria-label={t('settingsAttributeInput.moveDown', position)}
                      onClick={() => moveBy(entry, 1, last)}
                    >
                      <ArrowDown aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      ref={setRemoveRef(entry.key)}
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!loaded}
                      aria-label={t('settingsAttributeInput.remove', position)}
                      onClick={() => remove(entry, index)}
                    >
                      <X aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="ghost" size="sm" disabled={!loaded} onClick={() => remove(entry, index)}>
                    {t('settingsAttributeInput.clear')}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      ) : !multiple ? (
        <p className="text-sm">{t('settingsAttributeInput.none')}</p>
      ) : null}

      {registry.state === 'failed' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {t('settingsAttributeInput.loadFailed')}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t('settingsAttributeInput.retry')}
          </Button>
        </div>
      ) : registry.state === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('settingsAttributeInput.loading')}
        </p>
      ) : full ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('settingsAttributeInput.full', { max: REFERENCE_LIST_MAX_ENTRIES })}
        </p>
      ) : (
        <div className="space-y-1">
          <label htmlFor={searchId} className="sr-only">
            {t('settingsAttributeInput.search')}
          </label>
          <Input
            ref={searchRef}
            id={searchId}
            type="search"
            value={query}
            aria-describedby={describedById}
            placeholder={t('settingsAttributeInput.search')}
            onChange={(e) => setQuery(e.target.value)}
          />
          {offered.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('settingsAttributeInput.noResults')}
            </p>
          ) : (
            <>
              <ul className="max-h-60 overflow-y-auto rounded-md border">
                {offered.slice(0, RESULT_LIMIT).map((attribute) => {
                  const name = labelOf(attribute);
                  return (
                    <li key={attribute.key}>
                      <button
                        type="button"
                        aria-label={t(multiple ? 'settingsAttributeInput.add' : 'settingsAttributeInput.choose', { name })}
                        onClick={() => add(attribute)}
                        className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                        <span className="break-words">{name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {offered.length > RESULT_LIMIT ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t('settingsAttributeInput.showing', { shown: RESULT_LIMIT, total: offered.length })}
                </p>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}
