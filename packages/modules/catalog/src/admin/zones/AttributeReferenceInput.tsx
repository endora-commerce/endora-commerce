import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react';
import { apiAttributeTypeOf, type AdminZoneProps, type AttributeValueType } from '@endora-commerce/contracts';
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
 * - `multiple`: an ordered list, reordered by drag or by Up/Down (whose names
 *   say the position), removable; an attribute already chosen is not offered.
 * - single with `referenceFilter: 'single_select'`: only single-select
 *   attributes (API type `select`, stored `enum` or `select`) are offered, and
 *   *Clear* sends `''`.
 * - A stored key that does not resolve — or, single-select asked, resolves to
 *   another type — stays in its place as *Unavailable attribute* until removed.
 *
 * It reports through `onChange` and never saves (the host does). Read-only, it
 * is a plain list of labels. Labels and keys are text, never markup.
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

/** Results shown under the search at once; the search narrows the rest. */
const RESULT_LIMIT = 20;
/** Above this many columns the quote table scrolls (Q-16): a hint, not a cap. */
const MANY_ENTRIES = 4;

const isSingleSelect = (attribute: AttributeRow): boolean =>
  apiAttributeTypeOf(attribute.valueType, attribute.displayAsSlider) === 'select';

export default function AttributeReferenceInput(props: AdminZoneProps<'settings.setting.input'>): ReactNode {
  const { multiple, value, onChange, readOnly, referenceFilter, describedById } = props;
  const t = useTranslation('catalog');
  const language = useContext(AppLanguageContext)?.language ?? 'en';
  const searchId = useId();
  const instructionsId = useId();
  const [attributes, setAttributes] = useState<readonly AttributeRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ data: AttributeRow[] }>('/api/v1/admin/catalog/attributes')
      .then((res) => {
        if (live) setAttributes(res.data);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const singleSelectOnly = !multiple && referenceFilter === 'single_select';
  const byKey = useMemo(() => new Map((attributes ?? []).map((a) => [a.key, a])), [attributes]);
  const usable = (attribute: AttributeRow | undefined): AttributeRow | null =>
    attribute === undefined || (singleSelectOnly && !isSingleSelect(attribute)) ? null : attribute;

  const keys: readonly string[] = multiple ? (Array.isArray(value) ? value : []) : typeof value === 'string' && value !== '' ? [value] : [];
  const entries: Entry[] = keys.map((key) => ({ key, attribute: usable(byKey.get(key)) }));
  const labelOf = (attribute: AttributeRow): string =>
    pickLocalized(attribute.label, language) || attribute.labelDefault;
  const nameOf = (entry: Entry): string =>
    entry.attribute ? labelOf(entry.attribute) : t('settingsAttributeInput.unavailable');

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
    }),
    [t],
  );
  const reorder = useReorderList<Entry>({
    items: entries,
    getId: (entry) => entry.key,
    getLabel: nameOf,
    onReorder: (next) => reportKeys(next.map((entry) => entry.key)),
    labels: reorderLabels,
    disabled: readOnly || !multiple,
    instructionsId,
  });

  const chosen = new Set(keys);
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

  const unavailableChip = (
    <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-900">
      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {t('settingsAttributeInput.unavailable')}
    </span>
  );

  if (readOnly) {
    if (entries.length === 0) return <p className="text-sm">{t('settingsAttributeInput.none')}</p>;
    return (
      <ol aria-label={t('settingsAttributeInput.chosen')} className="list-decimal space-y-0.5 pl-5 text-sm">
        {entries.map((entry) => (
          <li key={entry.key}>{entry.attribute ? labelOf(entry.attribute) : unavailableChip}</li>
        ))}
      </ol>
    );
  }

  return (
    <div className="space-y-3" aria-describedby={describedById}>
      <ReorderAnnouncer
        message={reorder.announcement}
        instructions={t('settingsAttributeInput.reorder.instructions')}
        instructionsId={instructionsId}
      />
      {entries.length > 0 ? (
        <ol aria-label={t('settingsAttributeInput.chosen')} className="divide-y rounded-md border">
          {entries.map((entry, index) => {
            const name = nameOf(entry);
            const position = { name, position: index + 1, total: entries.length };
            return (
              <li
                key={entry.key}
                {...(multiple ? reorder.getItemProps(entry, index) : {})}
                className="flex items-center gap-2 px-2 py-1 text-sm"
              >
                {multiple ? (
                  <button
                    {...reorder.getHandleProps(entry, index)}
                    className="shrink-0 cursor-grab rounded p-0.5 text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 aria-pressed:bg-muted"
                  >
                    <GripVertical aria-hidden="true" className="h-4 w-4" />
                  </button>
                ) : null}
                <span className="min-w-0 flex-1 break-words">
                  {entry.attribute ? labelOf(entry.attribute) : unavailableChip}
                </span>
                {multiple ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={index === 0}
                      aria-label={t('settingsAttributeInput.moveUp', position)}
                      onClick={() => reorder.moveBy(entry.key, -1)}
                    >
                      <ArrowUp aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={index === entries.length - 1}
                      aria-label={t('settingsAttributeInput.moveDown', position)}
                      onClick={() => reorder.moveBy(entry.key, 1)}
                    >
                      <ArrowDown aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t('settingsAttributeInput.remove', { name })}
                      onClick={() => reportKeys(keys.filter((key) => key !== entry.key))}
                    >
                      <X aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={() => reportKeys([])}>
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

      {multiple && entries.length > MANY_ENTRIES ? (
        <p className="text-xs text-muted-foreground">{t('settingsAttributeInput.manyHint')}</p>
      ) : null}
      {!multiple && entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('settingsAttributeInput.emptySingleHint')}</p>
      ) : null}

      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {t('settingsAttributeInput.loadFailed')}
        </p>
      ) : attributes === null ? (
        <p className="text-sm text-muted-foreground">{t('settingsAttributeInput.loading')}</p>
      ) : (
        <div className="space-y-1">
          <label htmlFor={searchId} className="sr-only">
            {t('settingsAttributeInput.search')}
          </label>
          <Input
            id={searchId}
            type="search"
            value={query}
            placeholder={t('settingsAttributeInput.search')}
            onChange={(e) => setQuery(e.target.value)}
          />
          {offered.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('settingsAttributeInput.noResults')}</p>
          ) : (
            <ul className="max-h-60 overflow-y-auto rounded-md border">
              {offered.slice(0, RESULT_LIMIT).map((attribute) => {
                const name = labelOf(attribute);
                return (
                  <li key={attribute.key}>
                    <button
                      type="button"
                      aria-label={t(multiple ? 'settingsAttributeInput.add' : 'settingsAttributeInput.choose', { name })}
                      onClick={() => {
                        reportKeys(multiple ? [...keys, attribute.key] : [attribute.key]);
                        setQuery('');
                      }}
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
