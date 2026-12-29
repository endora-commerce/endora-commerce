import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CmsPageSummary } from '@endora-commerce/contracts';
// `apiClient` comes through the kit's published `lib` **barrel** rather than
// through `../../lib/api-client.js` — see the note in
// `../sales-channel-picker/SalesChannelPicker.tsx`: the barrel is the only
// spelling `vi.mock` can name from outside the package.
import { ApiError, apiClient } from '../../lib/index.js';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';
import { useTranslation } from '../../i18n/useTranslation.js';

/**
 * Searchable single-select CMS-page picker.
 *
 * Wraps <Combobox> over `GET /api/v1/admin/cms/pages` (cursor-paginated,
 * 250 ms debounce, stale responses discarded by sequence id). The
 * committed value is the page UUID. Pages seen via search are cached so
 * the selected label survives the matching row paginating away.
 *
 * **The request is built here** (feature 091, P2). Until this component moved
 * into the kit it called `cms`' own admin API client, which is a reach out of
 * the platform's frontend into a module's admin code. `CmsPageSummary` is
 * `@endora-commerce/contracts`', so only the one `GET` is rebuilt; the shape is
 * the module's published one and is not duplicated.
 */

interface CmsPageListResponse {
  data: CmsPageSummary[];
  nextCursor: string | null;
}

function listCmsPages(query: {
  q?: string;
  salesChannelId?: string;
  limit: number;
}): Promise<CmsPageListResponse> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.salesChannelId) params.set('salesChannelId', query.salesChannelId);
  params.set('limit', String(query.limit));
  return apiClient.get<CmsPageListResponse>(`/api/v1/admin/cms/pages?${params.toString()}`);
}

export interface CmsPagePickerProps {
  value: string | null;
  /** `page` is the row chosen, for a host that shows it at once; absent when cleared. */
  onChange: (pageId: string | null, page?: CmsPageSummary) => void;
  salesChannelId?: string;
  placeholder?: string;
  emptyMessage?: string;
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  /** The field fails the host's check: `aria-invalid` on it. The message is the host's. */
  invalid?: boolean | undefined;
  /** Ids of the host's text that describes the field, such as its error. */
  ariaDescribedBy?: string | undefined;
  /**
   * Pages never offered, whatever the search returns — a page editor's own
   * page and its descendants, for a parent picker (feature 163). A filter on
   * the client only: the server behind the write stays the authority.
   */
  excludeIds?: readonly string[];
  /**
   * The label shown for `value` until a search has returned that page — the
   * host usually already knows it, and the cache below starts empty.
   */
  selectedLabel?: string;
}

const SEARCH_DEBOUNCE_MS = 250;
const DEFAULT_LIMIT = 20;

/**
 * A failed read: the server's own message when it sent one, or `null` for the
 * picker's translated fallback — resolved at render, so the request does not
 * re-run when the bundle arrives (issue #1433).
 */
type ReadFailure = { message: string | null };

export function CmsPagePicker(props: CmsPagePickerProps): ReactNode {
  const [cache, setCache] = useState<Map<string, CmsPageSummary>>(() => new Map());
  const [options, setOptions] = useState<ComboboxOption<string>[]>([]);
  const [searching, setSearching] = useState(false);
  const t = useTranslation('core');
  const [error, setError] = useState<ReadFailure | null>(null);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  useEffect(() => (): void => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const runSearch = useCallback(
    async (query: string, seq: number): Promise<void> => {
      setSearching(true);
      setError(null);
      try {
        const trimmed = query.trim();
        const res = await listCmsPages({
          limit: DEFAULT_LIMIT,
          ...(trimmed.length > 0 ? { q: trimmed } : {}),
          ...(props.salesChannelId ? { salesChannelId: props.salesChannelId } : {}),
        });
        if (seq !== seqRef.current) return;
        setCache((prev) => {
          const next = new Map(prev);
          for (const p of res.data) next.set(p.id, p);
          return next;
        });
        const excluded = new Set(props.excludeIds ?? []);
        setOptions(
          res.data.filter((p) => !excluded.has(p.id)).map((p) => ({
            value: p.id,
            label: p.name,
            description: `/${p.slug}${p.status === 'published' ? '' : ` · ${p.status}`}`,
          })),
        );
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError({ message: err instanceof ApiError ? err.envelope.error.message : null });
        setOptions([]);
      } finally {
        if (seq === seqRef.current) setSearching(false);
      }
    },
    [props.salesChannelId, props.excludeIds],
  );

  const handleSearchChange = useCallback(
    (query: string): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      const seq = ++seqRef.current;
      timerRef.current = setTimeout(() => void runSearch(query, seq), SEARCH_DEBOUNCE_MS);
    },
    [runSearch],
  );

  const selectedLabel = useMemo(() => {
    if (!props.value) return '';
    return cache.get(props.value)?.name ?? props.selectedLabel ?? '';
  }, [props.value, cache, props.selectedLabel]);

  const emptyMessage =
    props.emptyMessage ??
    (error
      ? (error.message ?? t('cmsPicker.pages.searchFailed'))
      : searching
        ? t('cmsPicker.pages.searching')
        : t('cmsPicker.pages.empty'));

  return (
    <Combobox<string>
      options={options}
      value={props.value}
      onChange={(pageId) => props.onChange(pageId, pageId === null ? undefined : cache.get(pageId))}
      onSearchChange={handleSearchChange}
      manualFilter
      loading={searching}
      clearable={props.clearable ?? true}
      disabled={props.disabled ?? false}
      placeholder={props.placeholder ?? t('cmsPicker.pages.placeholder')}
      emptyMessage={emptyMessage}
      ariaLabel={props.ariaLabel ?? t('cmsPicker.pages.label')}
      id={props.id ?? ''}
      className={props.className ?? ''}
      {...(props.invalid === true ? { invalid: true } : {})}
      {...(props.ariaDescribedBy !== undefined ? { ariaDescribedBy: props.ariaDescribedBy } : {})}
      selectedLabel={selectedLabel}
    />
  );
}
