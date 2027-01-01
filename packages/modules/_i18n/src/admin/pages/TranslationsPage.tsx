import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, Languages, Upload } from 'lucide-react';
import type {
  TranslationLanguageEntry,
  TranslationOverrideStatus,
  TranslationRow,
  TranslationSurface,
} from '@endora-commerce/contracts';
import {
  FilterChip,
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  ModalDialog,
  ResponsiveTable,
  SalesChannelPicker,
  useDebouncedValue,
  useListPagination,
  type ListPageLoad,
} from '@endora-commerce/admin-kit/components';
import { ApiError, useAdminName, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, EmptyState, Label, Select } from '@endora-commerce/admin-kit/ui';
import {
  listSalesChannelNames,
  listTranslationScopeChannels,
  getTranslationSummary,
  listTranslationLanguages,
  listTranslations,
  type TranslationKeyRef,
  type TranslationSummary,
} from '../api.js';
import { TranslationEditor, type OrphanedOverride } from '../components/TranslationEditor.js';
import { TranslationImportDialog } from '../components/TranslationImportDialog.js';
import { translationsExportHref } from '../lib/csv-export.js';
import { inheritanceBadgeText, overlaySourceBadgeTexts } from '../lib/editor-model.js';
import { countLabel, formatPercent, type Translate } from '../lib/labels.js';

/** `ListTranslationsQuerySchema` serves at most 100 rows a page. */
const MAX_PAGE_SIZE = 100;

const READ_PERMISSION = 'translations:read';
const WRITE_PERMISSION = 'translations:write';
/** The storefront catalogue's one namespace, as the summary lists it (`STOREFRONT_NAMESPACE` on the backend). */
const STOREFRONT_NAMESPACE = 'storefront';

/** The statuses that need an operator — the stale-override report (FR-043). */
const ATTENTION_STATUSES = ['base_changed', 'incompatible', 'orphaned'] as const satisfies readonly TranslationOverrideStatus[];

/**
 * The language edited first: the admin's own when it is not English, else the
 * first other translation language, else English.
 */
function defaultLanguage(languages: readonly TranslationLanguageEntry[], adminLanguage: string): string {
  if (adminLanguage !== 'en' && languages.some((entry) => entry.code === adminLanguage)) return adminLanguage;
  return languages.find((entry) => entry.code !== 'en')?.code ?? 'en';
}

/** A key's text in one language, as one line: a message's text, a plural group's `other`. */
function lineOf(row: TranslationRow, language: string): string | null {
  const effective = row.perLanguage[language]?.effective;
  if (effective == null) return null;
  return effective.other ?? Object.values(effective).find((text) => typeof text === 'string') ?? null;
}

/** The channel an override is held at when the list names one: WP-3's `override.salesChannelId`. */
function overrideChannel(row: TranslationRow, language: string): string | null {
  return row.perLanguage[language]?.override?.salesChannelId ?? null;
}

function TextCell(props: {
  row: TranslationRow;
  language: string;
  t: Translate;
  badges: boolean;
  channelName: (id: string) => string;
}): ReactNode {
  const { row, language, t, badges, channelName } = props;
  const state = row.perLanguage[language];
  // An orphan resolves to nothing; its stored text is what there is to show.
  const text = lineOf(row, language) ?? (state?.override?.status === 'orphaned' ? (state.override.forms.other ?? null) : null);
  const heldAt = overrideChannel(row, language);
  const status = state?.override?.status;
  return (
    <div className="space-y-1">
      {text === null ? (
        <span className="text-muted-foreground">
          <span aria-hidden="true">—</span>
          <span className="sr-only">{t('translations.inherited.missing')}</span>
        </span>
      ) : (
        <span className="line-clamp-2 whitespace-pre-wrap break-words" lang={language}>
          {text}
        </span>
      )}
      {badges ? (
        <div className="flex flex-wrap gap-1">
          {state?.override ? (
            <Badge variant="outline">{t('translations.inherited.override')}</Badge>
          ) : (
            <Badge variant="outline">{inheritanceBadgeText(t, state?.inheritedFrom, language)}</Badge>
          )}
          {status !== undefined && status !== 'current' ? (
            <Badge variant={status === 'base_changed' ? 'warning' : 'destructive'}>{t(`translations.status.${status}`)}</Badge>
          ) : null}
          {heldAt !== null ? <Badge variant="secondary">{channelName(heldAt)}</Badge> : null}
        </div>
      ) : null}
    </div>
  );
}

function CompletenessDialog(props: {
  t: Translate;
  uiLanguage: string;
  languageLabel: string;
  summary: TranslationSummary['languages'][number] | undefined;
  moduleName: (id: string) => string;
  onClose: () => void;
}): ReactNode {
  const { t, uiLanguage, languageLabel, summary, moduleName, onClose } = props;
  const percent = (value: number): string => formatPercent(value, uiLanguage);
  return (
    <ModalDialog
      title={t('translations.completeness.title', { language: languageLabel })}
      onClose={onClose}
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t('translations.completeness.close')}
        </Button>
      }
    >
      {summary === undefined ? (
        <p className="text-sm text-muted-foreground">{t('translations.completeness.unavailable')}</p>
      ) : (
        <div className="space-y-4 text-sm">
          <p>
            <span className="font-medium">{t('translations.completeness.overall')}</span>{' '}
            <span>{percent(summary.completeness.overall)}</span>
          </p>
          <section className="space-y-1">
            <h3 className="font-medium">{t('translations.completeness.bySurface')}</h3>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {Object.entries(summary.completeness.bySurface).map(([surface, value]) => (
                <div key={surface} className="contents">
                  <dt>{t(`translations.surface.${surface}`)}</dt>
                  <dd className="text-end tabular-nums">{percent(value ?? 0)}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="space-y-1">
            <h3 className="font-medium">{t('translations.completeness.byModule')}</h3>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {Object.entries(summary.completeness.byModule)
                .sort(([a], [b]) => moduleName(a).localeCompare(moduleName(b), uiLanguage))
                .map(([moduleId, value]) => (
                  <div key={moduleId} className="contents">
                    <dt>{moduleName(moduleId)}</dt>
                    <dd className="text-end tabular-nums">{percent(value)}</dd>
                  </div>
                ))}
            </dl>
          </section>
        </div>
      )}
    </ModalDialog>
  );
}

/**
 * Settings → Translations (spec 206 WP-4): every text the platform ships,
 * per language, for the whole instance or one sales channel.
 *
 * The kit's `ListPage`: the language and the scope say *what* is being edited
 * and sit above the list with the overrides that need attention (FR-043);
 * the search and the module, surface and "show" filters narrow it (FR-021).
 * A row opens the editor as a side panel. Completeness per language is in the
 * language picker and, per surface and module, behind *Completeness* (FR-012).
 * *Export CSV* downloads the list as filtered, every page, for the language
 * edited; *Import CSV* checks a file before writing it (WP-9, #2425).
 *
 * A link may open the list narrowed (issue #4011): `?language=<code>` picks the language,
 * `&filter=missing` shows the texts missing in it, `&namespace=<module id>` one module. The address
 * is read once, when the screen opens; a language that is not offered leaves the screen as usual.
 */
export function TranslationsPage(): ReactNode {
  const t = useTranslation('core');
  const { language: uiLanguage } = useTranslationContext();
  const adminName = useAdminName();
  const { hasPermission } = useAuth();
  const canRead = hasPermission(READ_PERMISSION);
  const canWrite = hasPermission(WRITE_PERMISSION);
  const pager = useListPagination({ scope: 'i18n-translations', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncTotal } = pager;
  const { page, pageSize } = pager.query;

  const [languages, setLanguages] = useState<TranslationLanguageEntry[]>([]);
  const [language, setLanguage] = useState<string | null>(null);
  const [summary, setSummary] = useState<TranslationSummary | null>(null);
  const [surface, setSurface] = useState<TranslationSurface>('platform');
  const [search] = useSearchParams();
  const linked = useRef<{ language: string | null; missing: boolean } | null>({
    language: search.get('language'),
    missing: search.get('filter') === 'missing',
  });
  const [namespace, setNamespace] = useState(() => search.get('namespace') ?? '');
  const [filter, setFilter] = useState('');
  const [channelId, setChannelId] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const query = useDebouncedValue(q.trim());
  const [items, setItems] = useState<TranslationRow[]>([]);
  const [total, setTotal] = useState(0);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState<(TranslationKeyRef & { orphan?: OrphanedOverride }) | null>(null);
  const [completenessOpen, setCompletenessOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const languageId = useId();
  const scopeId = useId();
  const [channelNames, setChannelNames] = useState<ReadonlyMap<string, string> | null>(null);

  const scope = channelId ?? 'instance';
  const labelOf = useCallback(
    (code: string): string => languages.find((entry) => entry.code === code)?.nativeLabel ?? code,
    [languages],
  );

  // The translation languages and their completeness; the first answer picks the language edited.
  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    listTranslationLanguages()
      .then((list) => {
        if (!alive) return;
        setLanguages(list);
        const asked = linked.current;
        linked.current = null;
        if (asked?.language && list.some((entry) => entry.code === asked.language)) {
          setLanguage(asked.language);
          if (asked.missing) setFilter(`missingIn:${asked.language}`);
        } else {
          setLanguage((current) => current ?? defaultLanguage(list, uiLanguage));
        }
      })
      .catch(() => {
        // Without the list the screen still edits English; the picker offers it alone.
        if (alive) setLanguage((current) => current ?? 'en');
      });
    return (): void => {
      alive = false;
    };
  }, [canRead, uiLanguage, reloadKey]);

  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    getTranslationSummary()
      .then((next) => {
        if (alive) setSummary(next);
      })
      .catch(() => {
        // The counts and the module list are aids; the list works without them.
      });
    return (): void => {
      alive = false;
    };
  }, [canRead, reloadKey]);

  useEffect(() => {
    if (!canRead || language === null) return;
    let alive = true;
    setLoad((prev) => (prev.kind === 'ready' ? prev : { kind: 'loading' }));
    setBusy(true);
    listTranslations({
      surface,
      namespace,
      q: query,
      languages: language === 'en' ? ['en'] : ['en', language],
      scope,
      filter,
      page,
      pageSize,
    })
      .then((res) => {
        if (!alive) return;
        setItems(res.items);
        setTotal(res.total);
        syncTotal(res.total);
        setLoad({ kind: 'ready' });
      })
      .catch((err: unknown) => {
        if (alive) {
          setLoad({ kind: 'error', message: err instanceof ApiError ? err.envelope.error.message : t('translations.loadError') });
        }
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return (): void => {
      alive = false;
    };
  }, [canRead, language, surface, namespace, query, scope, filter, page, pageSize, reloadKey, syncTotal, t]);

  // Channel names — for the editor's title and the channel an orphan belongs to — read
  // once, when a channel is first in view.
  const needsChannelNames =
    importOpen || channelId !== null || items.some((row) => overrideChannel(row, language ?? 'en') !== null);
  useEffect(() => {
    if (!needsChannelNames || channelNames !== null) return;
    let alive = true;
    listSalesChannelNames(adminName)
      .then((names) => {
        if (alive) setChannelNames(names);
      })
      .catch(() => {
        if (alive) setChannelNames(new Map());
      });
    return (): void => {
      alive = false;
    };
  }, [needsChannelNames, channelNames, adminName]);
  /** A channel's name; one the list no longer has was deleted. */
  const channelName = useCallback(
    (id: string): string => channelNames?.get(id) ?? t('translations.orphan.deletedChannel'),
    [channelNames, t],
  );

  // The summary names its modules in the reader's language (issue #2480); an id it does not name is shown as is.
  // The storefront's catalogue is one namespace, not a module, so the summary names nothing for it; it reads as
  // the storefront surface's own label (issue #2519).
  const moduleName = useCallback(
    (id: string): string =>
      summary?.moduleNames[id] ?? (id === STOREFRONT_NAMESPACE ? t('translations.surface.storefront') : id),
    [summary, t],
  );
  const languageSummary = summary?.languages.find((entry) => entry.language === language);
  const modules = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of summary?.languages ?? []) for (const id of Object.keys(entry.completeness.byModule)) ids.add(id);
    return [...ids].sort((a, b) => moduleName(a).localeCompare(moduleName(b), uiLanguage));
  }, [summary, moduleName, uiLanguage]);

  if (!canRead) {
    return (
      <Alert>
        <AlertDescription>{t('translations.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const edited = language ?? 'en';
  const filtered = query !== '' || namespace !== '' || filter !== '';
  const changeFilter = (next: string): void => {
    setFilter(next);
    resetPage();
  };
  const clearFilters = (): void => {
    setQ('');
    setNamespace('');
    setFilter('');
    resetPage();
  };
  const reload = (): void => setReloadKey((key) => key + 1);

  const showOptions: { value: string; label: string }[] = [
    { value: '', label: t('translations.filter.show.all') },
    { value: 'overridden', label: t('translations.filter.show.overridden') },
    { value: `missingIn:${edited}`, label: t('translations.filter.show.missing', { language: labelOf(edited) }) },
    ...ATTENTION_STATUSES.map((status) => ({ value: `status:${status}`, label: t(`translations.status.${status}`) })),
    { value: 'source:overlay', label: t('translations.filter.show.overlay') },
    { value: 'source:module', label: t('translations.filter.show.module') },
  ];

  const attention = ATTENTION_STATUSES.filter((status) => (languageSummary?.statusCounts[status] ?? 0) > 0);

  const context = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1 text-sm">
          <label htmlFor={languageId} className="font-medium">
            {t('translations.filter.language')}
          </label>
          <Select
            id={languageId}
            className="w-64"
            value={edited}
            onChange={(event): void => {
              const next = event.target.value;
              setLanguage(next);
              // "Missing in …" follows the language it is about.
              if (filter.startsWith('missingIn:')) setFilter(`missingIn:${next}`);
              resetPage();
            }}
          >
            {(languages.length > 0 ? languages : [{ code: edited, nativeLabel: edited, shipped: true, completeness: 0 }]).map((entry) => (
              <option key={entry.code} value={entry.code}>
                {t('translations.language.option', { label: entry.nativeLabel, completeness: formatPercent(entry.completeness, uiLanguage) })}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid w-full gap-1 text-sm sm:w-72">
          <Label htmlFor={scopeId} className="font-medium">
            {t('translations.filter.scope')}
          </Label>
          <SalesChannelPicker
            id={scopeId}
            value={channelId}
            onChange={(next): void => {
              setChannelId(next);
              resetPage();
            }}
            activeOnly
            loadChannels={listTranslationScopeChannels}
            clearable
            ariaLabel={t('translations.filter.scope')}
            placeholder={t('translations.scope.instance')}
          />
        </div>
      </div>
      {channelId !== null ? (
        <Alert>
          <AlertDescription>{t('translations.scope.channelNote')}</AlertDescription>
        </Alert>
      ) : null}
      {attention.length > 0 ? (
        <div role="group" aria-label={t('translations.statusChips.label')} className="flex flex-wrap items-center gap-2">
          {attention.map((status) => (
            <FilterChip
              key={status}
              pressed={filter === `status:${status}`}
              onPressedChange={(pressed): void => changeFilter(pressed ? `status:${status}` : '')}
            >
              {t('translations.statusChip', {
                label: t(`translations.status.${status}`),
                count: languageSummary?.statusCounts[status] ?? 0,
              })}
            </FilterChip>
          ))}
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      <ListPage
        title={t('translations.page.title')}
        help={t('translations.page.help')}
        actions={
          <>
            <Button type="button" variant="outline" onClick={(): void => setCompletenessOpen(true)}>
              {t('translations.completeness.open')}
            </Button>
            <Button asChild variant="outline">
              <a href={translationsExportHref({ surface, namespace, q: query, languages: [edited], scope, filter })} download>
                <Download aria-hidden="true" />
                {t('translations.csv.export')}
              </a>
            </Button>
            {canWrite ? (
              <Button type="button" variant="outline" onClick={(): void => setImportOpen(true)}>
                <Upload aria-hidden="true" />
                {t('translations.csv.import')}
              </Button>
            ) : null}
          </>
        }
        tabs={context}
        toolbar={
          <ListToolbar
            className="min-w-0 flex-1"
            label={t('translations.toolbar')}
            search={
              <ListToolbarSearch
                ref={searchRef}
                label={t('translations.search.label')}
                placeholder={t('translations.search.label')}
                value={q}
                onValueChange={(next): void => {
                  setQ(next);
                  resetPage();
                }}
              />
            }
            filters={
              <>
                <Select
                  aria-label={t('translations.filter.module')}
                  className="w-48"
                  value={namespace}
                  onChange={(event): void => {
                    setNamespace(event.target.value);
                    resetPage();
                  }}
                >
                  <option value="">{t('translations.filter.module.all')}</option>
                  {modules.map((id) => (
                    <option key={id} value={id}>
                      {moduleName(id)}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={t('translations.filter.surface')}
                  className="w-44"
                  value={surface}
                  onChange={(event): void => {
                    setSurface(event.target.value as TranslationSurface);
                    resetPage();
                  }}
                >
                  <option value="platform">{t('translations.surface.platform')}</option>
                  <option value="storefront">{t('translations.surface.storefront')}</option>
                </Select>
                <Select
                  aria-label={t('translations.filter.show')}
                  className="w-52"
                  value={filter}
                  onChange={(event): void => changeFilter(event.target.value)}
                >
                  {showOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </>
            }
            filtersActive={filtered}
            onClearFilters={clearFilters}
          />
        }
        count={countLabel(t, 'translations.count', total, uiLanguage)}
        load={load}
        busy={busy}
        onRetry={reload}
        pagination={pager.footer(total)}
      >
        <ResponsiveTable
          data={items}
          label={t('translations.page.title')}
          keyExtractor={(row) => `${row.surface}:${row.namespace}:${row.key}`}
          emptyState={
            filtered ? (
              <EmptyState variant="no-results" title={t('translations.empty.title')} onClearFilters={clearFilters} focusAfterClear={searchRef} />
            ) : (
              <EmptyState icon={<Languages size={20} aria-hidden="true" />} title={t('translations.empty.none')} />
            )
          }
          columns={[
            {
              id: 'key',
              header: t('translations.column.key'),
              primary: true,
              render: (row) => (
                <div className="space-y-1">
                  <button
                    type="button"
                    className="break-all text-start font-mono text-sm font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={t(canWrite ? 'translations.openKey' : 'translations.viewKey', { key: row.key })}
                    onClick={(): void => {
                      const override = row.perLanguage[edited]?.override;
                      setEditing({
                        surface: row.surface,
                        namespace: row.namespace,
                        key: row.key,
                        ...(override?.status === 'orphaned'
                          ? {
                              orphan: {
                                forms: override.forms,
                                revision: override.revision,
                                salesChannelId: override.salesChannelId !== undefined ? override.salesChannelId : channelId,
                              },
                            }
                          : {}),
                      });
                    }}
                  >
                    {row.key}
                  </button>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span className="font-mono">{row.namespace}</span>
                    {row.shape === 'plural' ? <Badge variant="secondary">{t('translations.shape.plural')}</Badge> : null}
                    {row.source === 'overlay'
                      ? overlaySourceBadgeTexts(t, row.overlayModuleIds).map((label) => (
                          <Badge key={label} variant="secondary">
                            {label}
                          </Badge>
                        ))
                      : null}
                  </div>
                </div>
              ),
            },
            {
              id: 'en',
              header: labelOf('en'),
              render: (row) => <TextCell row={row} language="en" t={t} badges={edited === 'en'} channelName={channelName} />,
            },
            ...(edited === 'en'
              ? []
              : [
                  {
                    id: edited,
                    header: labelOf(edited),
                    render: (row: TranslationRow) => <TextCell row={row} language={edited} t={t} badges channelName={channelName} />,
                  },
                ]),
          ]}
        />
      </ListPage>
      {editing ? (
        <TranslationEditor
          target={editing}
          language={edited}
          scope={scope}
          scopeLabel={(() => {
            const heldAt = editing.orphan ? editing.orphan.salesChannelId : channelId;
            return heldAt === null ? undefined : channelName(heldAt);
          })()}
          orphan={editing.orphan}
          languages={languages}
          onClose={(): void => setEditing(null)}
          onChanged={reload}
        />
      ) : null}
      {importOpen ? (
        <TranslationImportDialog
          onClose={(): void => setImportOpen(false)}
          onImported={reload}
          channelName={(id): string => channelNames?.get(id) ?? id}
        />
      ) : null}
      {completenessOpen ? (
        <CompletenessDialog
          t={t}
          uiLanguage={uiLanguage}
          languageLabel={labelOf(edited)}
          summary={languageSummary}
          moduleName={moduleName}
          onClose={(): void => setCompletenessOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default TranslationsPage;
