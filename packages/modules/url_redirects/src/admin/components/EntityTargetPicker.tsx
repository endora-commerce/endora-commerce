import { useEffect, useRef, useState, type ReactNode } from 'react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Combobox, FormField, Input, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { CategorySelect, CmsPagePicker, ProductPicker } from '@endora-commerce/admin-kit/components';

/**
 * The entity a rule points at (`specs/213-url-redirects/` T069). Per entity type:
 *
 * - the admin kit's own picker where one exists — products, categories, CMS pages. Each reads the
 *   owner's admin list, so it offers only what that owner lets the operator see;
 * - otherwise the admin global search, narrowed to the record type whose name matches the entity
 *   type (`blog.post` for `blog_post`, `catalog.category` for `category`), when the operator's
 *   search offers one — the search applies its own permission and visibility rules;
 * - otherwise an id field. A type registered later (landing pages, spec 214) works this way with
 *   no code here, and the address the live check resolved shows what the id points at.
 *
 * While the search's offer is still being read the field is a disabled picker, not the id field it
 * may never become (designer review S16), and a search that failed says so rather than offering
 * "no results".
 *
 * The resolved address is shown in every case, so the operator sees where the visitor will land.
 */

export interface EntityTargetPickerProps {
  readonly entityType: string;
  readonly entityId: string | null;
  readonly onChange: (entityId: string | null) => void;
  readonly disabled: boolean;
  /** The address the live check resolved the target to, when it did. */
  readonly resolvedAddress: string | null;
  /**
   * The stored target's name (`targetLabel`, T159), when `entityId` is the stored rule's target and
   * its owner names it for this operator; the search picker shows it until a search names the entity.
   */
  readonly storedLabel?: string | null;
  readonly error?: string | null;
}

interface SearchCapability {
  readonly entityTypes: readonly { readonly entityType: string }[];
}

interface SearchHit {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
}

interface SearchResponse {
  readonly data: { readonly groups: readonly { readonly entityType: string; readonly hits: readonly SearchHit[] }[] };
}

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 20;

/** The search record type for an entity type: `<module>.<name>` whose name, or module and name joined, is the type. */
export function searchTypeFor(entityType: string, offered: readonly string[]): string | null {
  return offered.find((candidate) => {
    const [module, name] = candidate.split('.');
    return name === entityType || `${module}_${name}` === entityType;
  }) ?? null;
}

interface PickerControl {
  readonly id: string;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
}

function GlobalSearchPicker({
  searchType,
  value,
  onChange,
  onFailedChange,
  disabled,
  ariaLabel,
  control,
  failedMessage,
  storedLabel,
}: {
  readonly searchType: string;
  readonly value: string | null;
  readonly onChange: (next: string | null) => void;
  /** Told whether the latest search failed, so the field can say so as its error. */
  readonly onFailedChange: (failed: boolean) => void;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly control: PickerControl;
  readonly failedMessage: string;
  readonly storedLabel: string | null;
}): ReactNode {
  const { language } = useTranslationContext();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<ComboboxOption<string>[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const seen = useRef(new Map<string, string>());

  useEffect(() => {
    onFailedChange(failed);
  }, [failed, onFailedChange]);

  useEffect(() => {
    if (query.trim() === '') {
      setOptions([]);
      setFailed(false);
      return undefined;
    }
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({ q: query.trim(), entityTypes: searchType, language, limit: String(SEARCH_LIMIT) });
      apiClient
        .get<SearchResponse>(`/api/v1/admin/global-search?${params.toString()}`)
        .then((res) => {
          if (!live) return;
          const hits = res.data.groups.find((group) => group.entityType === searchType)?.hits ?? [];
          for (const hit of hits) seen.current.set(hit.id, hit.title);
          setOptions(hits.map((hit) => ({ value: hit.id, label: hit.title, description: hit.subtitle ?? undefined })));
          setFailed(false);
        })
        .catch(() => {
          if (!live) return;
          setOptions([]);
          setFailed(true);
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, searchType, language]);

  return (
    <Combobox
      id={control.id}
      options={options}
      value={value}
      onChange={onChange}
      onSearchChange={setQuery}
      manualFilter
      loading={loading}
      disabled={disabled}
      clearable
      ariaLabel={ariaLabel}
      ariaDescribedBy={control.describedBy}
      invalid={control.invalid}
      ariaRequired
      {...(failed ? { emptyMessage: failedMessage } : {})}
      {...(value === null
        ? {}
        : seen.current.has(value)
          ? { selectedLabel: seen.current.get(value) as string }
          : storedLabel !== null
            ? { selectedLabel: storedLabel }
            : {})}
    />
  );
}

/** What the global search offers this operator, read once per picker; `null` when it cannot be read. */
function useSearchTypes(): readonly string[] | null {
  const { language } = useTranslationContext();
  const [types, setTypes] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ data: SearchCapability }>(`/api/v1/admin/global-search/capability?language=${encodeURIComponent(language)}`)
      .then((res) => {
        if (live) setTypes((res?.data?.entityTypes ?? []).map((entry) => entry.entityType));
      })
      // The global search may be switched off or not permitted: the id field remains.
      .catch(() => {
        if (live) setTypes([]);
      });
    return () => {
      live = false;
    };
  }, [language]);
  return types;
}

function GenericEntityField(props: EntityTargetPickerProps & { readonly label: string }): ReactNode {
  const t = useTranslation('url_redirects');
  const types = useSearchTypes();
  const [searchFailed, setSearchFailed] = useState(false);
  const searchType = types === null ? null : searchTypeFor(props.entityType, types);
  const failedMessage = t('form.entity.searchFailed');
  if (types === null) {
    // Still reading what the search offers: a picker that cannot be used yet, not the id field.
    return (
      <FormField label={props.label} required>
        {(control) => (
          <Combobox
            id={control.id}
            options={[]}
            value={null}
            onChange={() => undefined}
            disabled
            loading
            ariaLabel={props.label}
            ariaDescribedBy={control['aria-describedby']}
          />
        )}
      </FormField>
    );
  }
  if (searchType !== null) {
    const error = props.error ?? (searchFailed ? failedMessage : null);
    return (
      <FormField label={props.label} error={error ?? undefined} required>
        {(control) => (
          <GlobalSearchPicker
            searchType={searchType}
            value={props.entityId}
            onChange={props.onChange}
            onFailedChange={setSearchFailed}
            disabled={props.disabled}
            ariaLabel={props.label}
            control={{ id: control.id, describedBy: control['aria-describedby'], invalid: control['aria-invalid'] === true }}
            failedMessage={failedMessage}
            storedLabel={props.storedLabel ?? null}
          />
        )}
      </FormField>
    );
  }
  return (
    <FormField label={t('form.field.entityId')} hint={t('form.hint.entityId')} error={props.error ?? undefined} required>
      <Input
        value={props.entityId ?? ''}
        disabled={props.disabled}
        spellCheck={false}
        autoComplete="off"
        className="font-mono"
        onChange={(event): void => {
          const next = event.target.value.trim();
          props.onChange(next === '' ? null : next);
        }}
      />
    </FormField>
  );
}

export function EntityTargetPicker(props: EntityTargetPickerProps): ReactNode {
  const t = useTranslation('url_redirects');
  const label = t('form.field.entity');
  let control: ReactNode;
  switch (props.entityType) {
    case 'product':
      control = (
        <FormField label={label} error={props.error ?? undefined} required group>
          <ProductPicker mode="select" value={props.entityId} onChange={props.onChange} disabled={props.disabled} ariaLabel={label} />
        </FormField>
      );
      break;
    case 'category':
      control = (
        <FormField label={label} error={props.error ?? undefined} required group>
          <CategorySelect value={props.entityId} onChange={props.onChange} disabled={props.disabled} ariaLabel={label} />
        </FormField>
      );
      break;
    case 'cms_page':
      control = (
        <FormField label={label} error={props.error ?? undefined} required group>
          <CmsPagePicker value={props.entityId} onChange={props.onChange} disabled={props.disabled} ariaLabel={label} />
        </FormField>
      );
      break;
    default:
      control = <GenericEntityField {...props} label={label} />;
  }
  return (
    <div className="space-y-2">
      {control}
      {props.resolvedAddress === null ? null : (
        <p className="text-sm text-muted-foreground">
          {t('form.resolvedAddress')} <code className="font-mono text-xs text-foreground">{props.resolvedAddress}</code>
        </p>
      )}
    </div>
  );
}
