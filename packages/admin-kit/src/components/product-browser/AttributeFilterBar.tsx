import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';
import { Select } from '../../ui/select.js';
import { COARSE_POINTER_ICON_HIT_AREA } from '../RowActionMenu.js';
import {
  fetchAttributeFilterOptions,
  fetchFilterableAttributes,
  type AttributeFilterRefusal,
  type ProductBrowserFilterAttribute,
  type ProductBrowserFilterOption,
} from './product-browser-api.js';

/** One chosen filter value, with the labels its chip shows. */
export interface ProductBrowserAttributeFilter {
  key: string;
  value: string;
  attributeLabel: string;
  valueLabel: string;
}

export interface AttributeFilterBarProps {
  /** In the order they were added. */
  value: readonly ProductBrowserAttributeFilter[];
  onChange: (next: ProductBrowserAttributeFilter[]) => void;
  /**
   * Why the last list request refused the filter (`attributeFilterRefusal`): a key not allowed
   * (`''` when the refusal named none), a value refused at one key, or the whole filter too slow;
   * `null` when nothing was refused.
   */
  refusal: AttributeFilterRefusal | null;
  disabled?: boolean | undefined;
}

/** The filters as the list request takes them: key → values, keys in first-added order. */
export function attributeFilterQuery(
  filters: readonly ProductBrowserAttributeFilter[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const filter of filters) (out[filter.key] ??= []).push(filter.value);
  return out;
}

type Load<T> = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: T };

/**
 * What the admin product list accepts in one request (contracts/catalog.md §3): more keys or
 * values per key answer 400 `VALIDATION_FAILED`, and the value terms are capped in all.
 */
const FILTER_KEYS_MAX = 10;
const FILTER_VALUES_PER_KEY_MAX = 20;
const FILTER_VALUES_MAX = 50;

/**
 * A typed number the list accepts: the plain decimal the server's `DECIMAL_NUMBER` reads (catalog
 * `admin-list-attribute-filter.ts`) — an optional sign, digits with an optional fraction or a bare
 * fraction, an optional exponent — and finite. `Number()` alone also reads `0x10`, `0b1`, `0o7` and
 * `Infinity`, which the server refuses.
 */
const DECIMAL_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const isDecimalNumber = (raw: string): boolean => DECIMAL_NUMBER.test(raw) && Number.isFinite(Number(raw));

const chipKey = (filter: ProductBrowserAttributeFilter): string => `${filter.key}\u0000${filter.value}`;

function labelIn(language: string, label: Readonly<Record<string, string>>, fallback: string): string {
  return label[language] ?? label[language.split('-')[0] ?? language] ?? fallback;
}

/**
 * The product browser's attribute filter bar (`specs/208-quote-line-editing/` FR-011, research
 * R-8). Collapsed behind *Filters (n)*; the chosen values stay visible as removable chips either
 * way. Expanded, it offers the attributes the catalogue marks filterable in two groups, *Product*
 * and *Variant* (by `isVariantAxis`), each as one compact row — attribute, value, *Add filter* —
 * so a catalogue with many filterable attributes does not turn the drawer into a long form
 * (Hick's law). Option attributes offer their options, booleans yes/no, the rest a typed value.
 *
 * The attributes are read on first expand, an attribute's options when it is chosen. Every value
 * is checked here before it is offered to the list: a typed number that is not one is refused
 * on the field, without a request (a plain decimal, as the server reads it). A refusal the server
 * still answers (`refusal`) is shown as a non-blocking alert: a key not allowed or a value refused
 * names the attribute and marks its chip; a filter past the server's statement timeout asks to
 * narrow the filters, with no Retry, since asking again reruns the same slow query. The list and
 * the selection stay either way, and the bar stays usable. *Add filter* is disabled, with the reason, at the list route's limits (10
 * attributes, 20 values of one, 50 in all). After *Add filter* focus returns to the attribute
 * field; a removed chip hands it to the next chip, else the previous, else *Filters*.
 */
export function AttributeFilterBar(props: AttributeFilterBarProps): ReactNode {
  const { value, onChange, refusal, disabled = false } = props;
  const refusedKey = refusal === null || refusal.kind === 'tooBroad' ? null : refusal.key;
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const alertId = `${baseId}-refused`;

  const [expanded, setExpanded] = useState(false);
  const [attributes, setAttributes] = useState<Load<ProductBrowserFilterAttribute[]> | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // A removed chip takes its button with it: focus moves to the next chip's, else the previous
  // one's, else the Filters button (WCAG 2.4.3). Resolved after the commit that removed it.
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const chipButtons = useRef(new Map<string, HTMLButtonElement>()).current;
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    (chipButtons.get(target) ?? toggleRef.current)?.focus();
  });

  useEffect(() => {
    // Loaded once per opening of the dialog; again only after a failure (Retry).
    if (!expanded || (attributes !== null && attributes.kind !== 'error')) return;
    let cancelled = false;
    setAttributes({ kind: 'loading' });
    fetchFilterableAttributes().then(
      (data) => {
        if (!cancelled) setAttributes({ kind: 'ready', data });
      },
      () => {
        if (!cancelled) setAttributes({ kind: 'error' });
      },
    );
    return (): void => {
      cancelled = true;
    };
    // `attributes` is read only to skip a second load; it is not a reason to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, reloadToken]);

  const labelOf = useCallback(
    (attribute: ProductBrowserFilterAttribute): string => labelIn(language, attribute.label, attribute.labelDefault),
    [language],
  );

  const add = (filter: ProductBrowserAttributeFilter): void => {
    if (value.some((current) => current.key === filter.key && current.value === filter.value)) return;
    onChange([...value, filter]);
  };
  const remove = (filter: ProductBrowserAttributeFilter): void => {
    const index = value.indexOf(filter);
    const neighbour = value[index + 1] ?? value[index - 1];
    pendingFocus.current = neighbour !== undefined ? chipKey(neighbour) : '';
    onChange(value.filter((current) => current !== filter));
  };
  const clearAll = (): void => {
    pendingFocus.current = '';
    onChange([]);
  };

  /** Why one more value of `key` cannot be added, or `null` when it can. */
  const limitFor = (key: string): string | null => {
    if (value.length >= FILTER_VALUES_MAX) return t('productBrowser.filters.limit.total', { max: FILTER_VALUES_MAX });
    const ofKey = value.filter((filter) => filter.key === key).length;
    if (ofKey >= FILTER_VALUES_PER_KEY_MAX) {
      return t('productBrowser.filters.limit.values', { max: FILTER_VALUES_PER_KEY_MAX });
    }
    if (ofKey === 0 && new Set(value.map((filter) => filter.key)).size >= FILTER_KEYS_MAX) {
      return t('productBrowser.filters.limit.keys', { max: FILTER_KEYS_MAX });
    }
    return null;
  };

  const refusedLabel =
    refusedKey === null
      ? null
      : refusedKey === ''
        ? ''
        : (value.find((filter) => filter.key === refusedKey)?.attributeLabel ?? refusedKey);

  const groups = useMemo(() => {
    if (attributes?.kind !== 'ready') return null;
    return {
      product: attributes.data.filter((a) => a.level === 'product'),
      variant: attributes.data.filter((a) => a.level === 'variant'),
    };
  }, [attributes]);

  return (
    <div className="border-b bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={toggleRef}
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={expanded}
          aria-controls={panelId}
          disabled={disabled}
          onClick={(): void => setExpanded((open) => !open)}
        >
          <SlidersHorizontal aria-hidden="true" />
          {t('productBrowser.filters.title', { count: value.length })}
        </Button>
        {value.length > 0 ? (
          <>
            <ul aria-label={t('productBrowser.filters.active')} className="flex flex-wrap gap-1">
              {value.map((filter) => {
                const text = t('productBrowser.filters.chip', { attribute: filter.attributeLabel, value: filter.valueLabel });
                const refused = refusedKey === filter.key;
                return (
                  <li
                    key={chipKey(filter)}
                    data-invalid={refused || undefined}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pl-2.5 pr-1 text-xs',
                      refused && 'border-destructive text-destructive',
                    )}
                  >
                    <span>{text}</span>
                    <button
                      ref={(element): void => {
                        if (element) chipButtons.set(chipKey(filter), element);
                        else chipButtons.delete(chipKey(filter));
                      }}
                      type="button"
                      aria-describedby={refused ? alertId : undefined}
                      className={cn(
                        'inline-flex size-5 items-center justify-center rounded-full pointer-coarse:size-8 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                        COARSE_POINTER_ICON_HIT_AREA,
                      )}
                      aria-label={t('productBrowser.filters.remove', {
                        attribute: filter.attributeLabel,
                        value: filter.valueLabel,
                      })}
                      disabled={disabled}
                      onClick={(): void => remove(filter)}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
            <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={clearAll}>
              {t('productBrowser.filters.clearAll')}
            </Button>
          </>
        ) : null}
      </div>

      {refusal?.kind === 'tooBroad' ? (
        <p id={alertId} role="alert" className="mt-2 text-sm text-destructive">
          {t('productBrowser.filters.tooBroad')}
        </p>
      ) : refusedLabel !== null ? (
        <p id={alertId} role="alert" className="mt-2 text-sm text-destructive">
          {refusedLabel === ''
            ? t('productBrowser.filters.notAllowedUnknown')
            : refusal?.kind === 'invalidValue'
              ? t('productBrowser.filters.valueRefused', { attribute: refusedLabel })
              : t('productBrowser.filters.notAllowed', { attribute: refusedLabel })}
        </p>
      ) : null}

      {expanded ? (
        <div id={panelId} className="mt-2">
          {attributes === null || attributes.kind === 'loading' ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('productBrowser.filters.loading')}
            </p>
          ) : attributes.kind === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <span>{t('productBrowser.filters.loadError')}</span>
              <Button type="button" variant="outline" size="sm" onClick={(): void => setReloadToken((n) => n + 1)}>
                {t('productBrowser.action.retry')}
              </Button>
            </div>
          ) : groups !== null && groups.product.length + groups.variant.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('productBrowser.filters.empty')}</p>
          ) : groups !== null ? (
            <div className="grid gap-2 lg:grid-cols-2">
              {groups.product.length > 0 ? (
                <AttributeGroup
                  legend={t('productBrowser.filters.productGroup')}
                  attributes={groups.product}
                  labelOf={labelOf}
                  language={language}
                  disabled={disabled}
                  limitFor={limitFor}
                  onAdd={add}
                />
              ) : null}
              {groups.variant.length > 0 ? (
                <AttributeGroup
                  legend={t('productBrowser.filters.variantGroup')}
                  help={t('productBrowser.filters.variantHelp')}
                  attributes={groups.variant}
                  labelOf={labelOf}
                  language={language}
                  disabled={disabled}
                  limitFor={limitFor}
                  onAdd={add}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface AttributeGroupProps {
  legend: string;
  help?: string | undefined;
  attributes: readonly ProductBrowserFilterAttribute[];
  labelOf: (attribute: ProductBrowserFilterAttribute) => string;
  language: string;
  disabled: boolean;
  /** Why one more value of this attribute cannot be added (the server's limits), or `null`. */
  limitFor: (key: string) => string | null;
  onAdd: (filter: ProductBrowserAttributeFilter) => void;
}

/** One group's row: the attribute, its value control and *Add filter*. */
function AttributeGroup(props: AttributeGroupProps): ReactNode {
  const { legend, help, attributes, labelOf, language, disabled, limitFor, onAdd } = props;
  const t = useTranslation('core');
  const baseId = useId();
  const helpId = `${baseId}-help`;
  const errorId = `${baseId}-error`;
  const limitId = `${baseId}-limit`;
  const attributeRef = useRef<HTMLSelectElement | null>(null);

  const [chosenKey, setChosenKey] = useState('');
  const [draft, setDraft] = useState('');
  const [numberInvalid, setNumberInvalid] = useState(false);
  const [options, setOptions] = useState<ReadonlyMap<string, Load<ProductBrowserFilterOption[]>>>(() => new Map());
  const chosen = attributes.find((a) => a.key === chosenKey) ?? null;

  const loadOptions = useCallback((attribute: ProductBrowserFilterAttribute): void => {
    setOptions((prev) => new Map(prev).set(attribute.id, { kind: 'loading' }));
    fetchAttributeFilterOptions(attribute.id).then(
      (data) => setOptions((prev) => new Map(prev).set(attribute.id, { kind: 'ready', data })),
      () => setOptions((prev) => new Map(prev).set(attribute.id, { kind: 'error' })),
    );
  }, []);

  const choose = (key: string): void => {
    setChosenKey(key);
    setDraft('');
    setNumberInvalid(false);
    const attribute = attributes.find((a) => a.key === key);
    if (attribute?.kind === 'options' && attribute.options === undefined && options.get(attribute.id)?.kind !== 'ready') {
      loadOptions(attribute);
    }
  };

  const chosenOptions: Load<readonly ProductBrowserFilterOption[]> | undefined =
    chosen?.kind !== 'options'
      ? undefined
      : chosen.options !== undefined
        ? { kind: 'ready', data: chosen.options }
        : options.get(chosen.id);
  const limit = chosen === null ? null : limitFor(chosen.key);

  const submit = (): void => {
    if (chosen === null || limit !== null) return;
    const raw = draft.trim();
    if (raw === '') return;
    if (chosen.kind === 'number' && !isDecimalNumber(raw)) {
      setNumberInvalid(true);
      return;
    }
    let valueLabel = raw;
    if (chosen.kind === 'boolean') {
      valueLabel = raw === 'true' ? t('productBrowser.filters.yes') : t('productBrowser.filters.no');
    } else if (chosen.kind === 'options' && chosenOptions?.kind === 'ready') {
      const option = chosenOptions.data.find((o) => o.value === raw);
      if (option) valueLabel = labelIn(language, option.label, option.labelDefault);
    }
    onAdd({ key: chosen.key, value: raw, attributeLabel: labelOf(chosen), valueLabel });
    setDraft('');
    // *Add filter* disables itself with the value cleared: the next filter starts at the attribute.
    attributeRef.current?.focus();
  };

  const valueLabel = t('productBrowser.filters.value');
  let valueControl: ReactNode = null;
  if (chosen?.kind === 'boolean') {
    valueControl = (
      <Select aria-label={valueLabel} value={draft} disabled={disabled} onChange={(e): void => setDraft(e.target.value)}>
        <option value="">{t('productBrowser.filters.choose')}</option>
        <option value="true">{t('productBrowser.filters.yes')}</option>
        <option value="false">{t('productBrowser.filters.no')}</option>
      </Select>
    );
  } else if (chosen?.kind === 'options') {
    valueControl = (
      <Select
        aria-label={valueLabel}
        value={draft}
        disabled={disabled || chosenOptions?.kind !== 'ready'}
        aria-busy={chosenOptions?.kind === 'loading' || undefined}
        onChange={(e): void => setDraft(e.target.value)}
      >
        <option value="">
          {chosenOptions?.kind === 'ready' ? t('productBrowser.filters.choose') : t('productBrowser.filters.loading')}
        </option>
        {chosenOptions?.kind === 'ready'
          ? chosenOptions.data.map((o) => (
              <option key={o.value} value={o.value}>
                {labelIn(language, o.label, o.labelDefault)}
              </option>
            ))
          : null}
      </Select>
    );
  } else if (chosen !== null) {
    valueControl = (
      <Input
        type="text"
        inputMode={chosen.kind === 'number' ? 'decimal' : undefined}
        autoComplete="off"
        aria-label={valueLabel}
        aria-invalid={numberInvalid || undefined}
        aria-describedby={numberInvalid ? errorId : undefined}
        placeholder={t('productBrowser.filters.valuePlaceholder')}
        value={draft}
        disabled={disabled}
        onChange={(e): void => {
          setDraft(e.target.value);
          setNumberInvalid(false);
        }}
        onKeyDown={(e): void => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      />
    );
  }

  return (
    <fieldset className="min-w-0 rounded-md border p-2" aria-describedby={help !== undefined ? helpId : undefined}>
      <legend className="px-1 text-xs font-medium">{legend}</legend>
      {help !== undefined ? (
        <p id={helpId} className="mb-1.5 text-xs text-muted-foreground">
          {help}
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-2 [&>*]:pointer-coarse:min-h-11">
        <Select
          ref={attributeRef}
          className="w-auto min-w-[9rem] flex-1"
          aria-label={t('productBrowser.filters.attribute')}
          value={chosenKey}
          disabled={disabled}
          onChange={(e): void => choose(e.target.value)}
        >
          <option value="">{t('productBrowser.filters.choose')}</option>
          {attributes.map((attribute) => (
            <option key={attribute.key} value={attribute.key}>
              {labelOf(attribute)}
            </option>
          ))}
        </Select>
        {valueControl !== null ? <div className="min-w-[9rem] flex-1">{valueControl}</div> : null}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-9"
          disabled={disabled || chosen === null || draft.trim() === '' || limit !== null}
          aria-describedby={limit !== null ? limitId : undefined}
          onClick={submit}
        >
          {t('productBrowser.filters.add')}
        </Button>
      </div>
      {limit !== null ? (
        <p id={limitId} className="mt-1.5 text-xs text-muted-foreground">
          {limit}
        </p>
      ) : null}
      {chosenOptions?.kind === 'error' && chosen !== null ? (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
          <span>{t('productBrowser.filters.loadError')}</span>
          <Button type="button" variant="outline" size="sm" onClick={(): void => loadOptions(chosen)}>
            {t('productBrowser.action.retry')}
          </Button>
        </div>
      ) : null}
      {numberInvalid ? (
        <p id={errorId} className="mt-1 text-xs text-destructive">
          {t('productBrowser.filters.numberInvalid')}
        </p>
      ) : null}
    </fieldset>
  );
}
