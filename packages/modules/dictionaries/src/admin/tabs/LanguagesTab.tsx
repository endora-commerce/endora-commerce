import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Languages, Plus } from 'lucide-react';
import { PaginationFooter, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import type {
  Country,
  CreateDictionaryLanguageRequest,
  DictionaryLanguage,
  UpdateDictionaryLanguageRequest,
} from '@endora-commerce/contracts';
import { normalize, type PageSizeOption } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, EmptyState, FormField, InlineStatus, Input, Label, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { dictionaryClient } from '../api/client.js';
import { DictionaryRowActions } from '../components/DictionaryRowActions.js';
import { EntryStatusBadges } from '../components/EntryStatusBadges.js';
import { RowReorder } from '../components/RowReorder.js';
import { TranslationsDrawer } from '../components/TranslationsDrawer.js';
import { useDictionaryTab, type DictionaryTabProps } from '../lib/dictionary-tab.js';
import { formatDictionaryError } from '../lib/format-error.js';

interface LanguageFormState {
  code: string;
  label: string;
  nativeLabel: string;
  isRtl: boolean;
  fallbackCode: string;
  isActive: boolean;
  sortOrder: number;
}

type StatusFilter = 'all' | 'active' | 'inactive';

/**
 * How many country chips a row shows before folding the rest into a count.
 * English is used in some ninety countries and territories; the column has to
 * stay one line tall for the list to stay scannable.
 */
const VISIBLE_COUNTRY_CHIPS = 4;

/** The dictionary holds every ISO 639-1 language, so the list is paged. */
const DEFAULT_PAGE_SIZE: PageSizeOption = 50;

const emptyLanguage: LanguageFormState = {
  code: '',
  label: '',
  nativeLabel: '',
  isRtl: false,
  fallbackCode: '',
  isActive: true,
  sortOrder: 1000,
};

export function LanguagesTab({ ref, onEmptyChange, canWrite = false }: DictionaryTabProps = {}): ReactNode {
  const t = useTranslation('dictionaries');
  const { confirm, confirmDialog } = useConfirmDialog();
  const [rows, setRows] = useState<DictionaryLanguage[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [translationCompleteness, setTranslationCompleteness] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<DictionaryLanguage | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<LanguageFormState>(emptyLanguage);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<PageSizeOption>(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [assocSaving, setAssocSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An action's result is said beside the list's toolbar, in an always-mounted
  // polite region, not as a success banner (issue #1499, DEC-12 a).
  const actionStatus = useInlineStatus();
  const searchId = useId();
  // Where focus returns after the empty state's "Clear filters" (WCAG 2.2 SC 2.4.3).
  const searchRef = useRef<HTMLInputElement>(null);
  // Read through a ref so `load` keeps one identity while the bundle arrives.
  const tRef = useRef(t);
  tRef.current = t;
  const formatError = (err: unknown, fallback: string): string => formatDictionaryError(err, fallback, tRef.current);

  const load = useCallback(async (): Promise<DictionaryLanguage[]> => {
    setLoading(true);
    setError(null);
    try {
      const [languagePage, countryPage] = await Promise.all([
        dictionaryClient.listLanguages({ pageSize: 250, sort: 'sortOrder' }),
        dictionaryClient.listCountries({ pageSize: 250, sort: 'sortOrder' }),
      ]);
      setRows(languagePage.data);
      setCountries(countryPage.data);
      // The rows are on screen before the badges are: completeness is one
      // request per language, and only an active language has any — a
      // translation cannot be saved in an inactive one, and nothing serves it.
      setLoading(false);
      setTranslationCompleteness(
        await loadTranslationCompleteness(
          'language',
          languagePage.data.filter((row) => row.isActive).map((row) => row.code),
          languagePage.data,
        ),
      );
      return languagePage.data;
    } catch (err) {
      setError(formatDictionaryError(err, tRef.current('languages.error.load'), tRef.current));
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const countryLabels = useMemo(
    () => new Map(countries.map((country) => [country.code, country.label])),
    [countries],
  );

  const filtered = useMemo(() => {
    const needle = normalize(search);
    return rows.filter((row) => {
      if (status === 'active' && !row.isActive) return false;
      if (status === 'inactive' && row.isActive) return false;
      if (!needle) return true;
      // A language is found by the countries that use it too — by code or by
      // name — which is the question "what do they speak in Switzerland".
      return [
        row.code,
        row.label,
        row.nativeLabel,
        row.fallbackCode ?? '',
        ...row.countries,
        ...row.countries.map((code) => countryLabels.get(code) ?? ''),
      ]
        .map(normalize)
        .join(' ')
        .includes(needle);
    });
  }, [rows, search, status, countryLabels]);

  // A filter change starts from the first page of its own results.
  useEffect(() => {
    setPage(0);
  }, [search, status, pageSize]);

  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = useMemo(
    () => filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize),
    [filtered, currentPage, pageSize],
  );
  // Reordering swaps with the neighbour in the whole list, so "first" and
  // "last" are positions in it and not on the page being shown.
  const firstCode = rows[0]?.code;
  const lastCode = rows[rows.length - 1]?.code;

  const openCreate = (): void => {
    actionStatus.clear();
    setCreating(true);
    setSelected(null);
    setForm({ ...emptyLanguage, sortOrder: nextSortOrder(rows) });
  };

  const { firstFieldRef, create } = useDictionaryTab({
    ref,
    onEmptyChange,
    empty: !loading && error === null && rows.length === 0,
    openCreate,
  });
  const addButton = (
    <Button type="button" onClick={create}>
      <Plus aria-hidden="true" />
      {t('languages.addLanguage')}
    </Button>
  );

  const openEdit = (row: DictionaryLanguage): void => {
    setCreating(false);
    setSelected(row);
    setForm({
      code: row.code,
      label: row.label,
      nativeLabel: row.nativeLabel,
      isRtl: row.isRtl,
      fallbackCode: row.fallbackCode ?? '',
      isActive: row.isActive,
      sortOrder: row.sortOrder,
    });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      if (creating) {
        const input: CreateDictionaryLanguageRequest = {
          code: form.code.trim(),
          label: form.label.trim(),
          nativeLabel: form.nativeLabel.trim(),
          isRtl: form.isRtl,
          isActive: form.isActive,
          sortOrder: form.sortOrder,
          ...(form.fallbackCode ? { fallbackCode: form.fallbackCode } : {}),
        };
        await dictionaryClient.createLanguage(input);
        actionStatus.show(t('language.created', { code: input.code }));
      } else if (selected) {
        const input: UpdateDictionaryLanguageRequest = {
          label: form.label.trim(),
          nativeLabel: form.nativeLabel.trim(),
          isRtl: form.isRtl,
          fallbackCode: form.fallbackCode || null,
          isActive: form.isActive,
          sortOrder: form.sortOrder,
        };
        await dictionaryClient.updateLanguage(selected.code, input);
        actionStatus.show(t('language.saved', { code: selected.code }));
      }
      const fresh = await load();
      const code = creating ? form.code.trim() : selected?.code;
      const nextSelected = fresh.find((row) => row.code === code) ?? null;
      setCreating(false);
      setSelected(nextSelected);
      if (nextSelected) openEdit(nextSelected);
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.save')));
    } finally {
      setSaving(false);
    }
  };

  const setDefault = async (code: string): Promise<void> => {
    try {
      await dictionaryClient.setDefaultLanguage(code);
      actionStatus.show(t('language.madeDefault', { code }));
      await load();
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.setDefault')));
    }
  };

  const remove = async (code: string): Promise<void> => {
    const ok = await confirm({
      message: t('language.deleteConfirm', { code }),
      confirmLabel: t('action.delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await dictionaryClient.deleteLanguage(code);
      actionStatus.show(t('language.deleted', { code }));
      const fresh = await load();
      setSelected(fresh.find((row) => row.code === selected?.code) ?? null);
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.delete')));
    }
  };

  const move = async (row: DictionaryLanguage, direction: -1 | 1): Promise<void> => {
    const ordered = [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
    const index = ordered.findIndex((item) => item.code === row.code);
    const other = ordered[index + direction];
    if (!other) return;
    try {
      await dictionaryClient.updateLanguage(row.code, { sortOrder: other.sortOrder });
      await dictionaryClient.updateLanguage(other.code, { sortOrder: row.sortOrder });
      await load();
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.reorder')));
    }
  };

  const setAssociation = async (
    language: DictionaryLanguage,
    countryCode: string,
    enabled: boolean,
  ): Promise<void> => {
    setAssocSaving(countryCode);
    setError(null);
    try {
      if (enabled) {
        await dictionaryClient.upsertLanguageCountry(language.code, countryCode);
      } else {
        await dictionaryClient.removeLanguageCountry(language.code, countryCode);
      }
      const fresh = await load();
      const nextSelected = fresh.find((row) => row.code === language.code) ?? null;
      setSelected(nextSelected);
      if (nextSelected) openEdit(nextSelected);
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.association')));
    } finally {
      setAssocSaving(null);
    }
  };

  const makePrimary = async (language: DictionaryLanguage, countryCode: string): Promise<void> => {
    setAssocSaving(countryCode);
    setError(null);
    try {
      await dictionaryClient.upsertLanguageCountry(language.code, countryCode, { isPrimary: true });
      actionStatus.show(t('language.primarySet', { country: countryCode, language: language.code }));
      const fresh = await load();
      const nextSelected = fresh.find((row) => row.code === language.code) ?? null;
      setSelected(nextSelected);
      if (nextSelected) openEdit(nextSelected);
    } catch (err) {
      actionStatus.clear();
      setError(formatError(err, t('error.primary')));
    } finally {
      setAssocSaving(null);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
      <Card>
        <CardHeader className="gap-3 md:flex-row md:items-center md:space-y-0">
          <div className="flex w-full flex-wrap gap-2 md:w-auto">
            <Label htmlFor={searchId} className="sr-only">
              {t('languages.searchLabel')}
            </Label>
            <Input
              ref={searchRef}
              id={searchId}
              type="search"
              className="min-w-56 md:w-72"
              placeholder={t('languages.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              className="w-auto"
              aria-label={t('languages.filter.status')}
              value={status}
              onChange={(e) => setStatus(e.target.value as StatusFilter)}
            >
              <option value="all">{t('languages.filter.all')}</option>
              <option value="active">{t('languages.filter.active')}</option>
              <option value="inactive">{t('languages.filter.inactive')}</option>
            </Select>
            <InlineStatus {...actionStatus.props} className="self-center" />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('languages.catalogueHint')}</p>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">{t('languages.loading')}</p>
          ) : filtered.length === 0 ? (
            // "The dictionary holds none" and "the filters hide them all" are
            // two situations with two next steps (#1448, DS-15). While the
            // dictionary is empty its Add is here and not in the page header
            // (#1562): one primary per view.
            search.trim() !== '' || status !== 'all' ? (
              <EmptyState
                variant="no-results"
                title={t('languages.empty')}
                onClearFilters={() => {
                  setSearch('');
                  setStatus('all');
                }}
                focusAfterClear={searchRef}
              />
            ) : (
              <EmptyState
                icon={<Languages size={20} />}
                title={t('languages.emptyState.title')}
                description={t(canWrite ? 'languages.emptyState.body' : 'languages.emptyState.bodyReadOnly')}
                {...(canWrite ? { action: addButton } : {})}
              />
            )
          ) : (
            <Table aria-label={t('languages.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('languages.column.code')}</TableHead>
                  <TableHead>{t('languages.column.label')}</TableHead>
                  <TableHead>{t('languages.column.fallback')}</TableHead>
                  <TableHead>{t('languages.column.countries')}</TableHead>
                  <TableHead>{t('languages.column.status')}</TableHead>
                  <TableHead>{t('languages.column.sort')}</TableHead>
                  <TableHead className="w-[1%] whitespace-nowrap">
                    {t('languages.column.actions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => (
                  <TableRow key={row.code}>
                    <TableCell className="font-mono text-xs">{row.code}</TableCell>
                    <TableCell>
                      <div>{row.label}</div>
                      <div className="text-xs text-muted-foreground">{row.nativeLabel}</div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.fallbackCode ?? '—'}</TableCell>
                    <TableCell>
                      <CountryChips codes={row.countries} labels={countryLabels} />
                    </TableCell>
                    <TableCell>
                      <EntryStatusBadges
                        isDefault={row.isDefault}
                        isActive={row.isActive}
                        translationsComplete={translationCompleteness[row.code] ?? null}
                        showTranslations={row.isActive}
                      />
                    </TableCell>
                    <TableCell>{row.sortOrder}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1 items-center">
                        <RowReorder
                          canWrite={canWrite}
                          onMove={(direction) => void move(row, direction)}
                          first={row.code === firstCode}
                          last={row.code === lastCode}
                        />
                        <DictionaryRowActions
                          code={row.code}
                          isDefault={row.isDefault}
                          isActive={row.isActive}
                          canWrite={canWrite}
                          onEdit={() => {
                            actionStatus.clear();
                            openEdit(row);
                          }}
                          onSetDefault={() => void setDefault(row.code)}
                          onDelete={() => void remove(row.code)}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {loading || filtered.length === 0 ? null : (
            <PaginationFooter
              page={currentPage}
              pageSize={pageSize}
              total={filtered.length}
              onPageSizeChange={setPageSize}
              onPrev={() => setPage(Math.max(0, currentPage - 1))}
              onNext={() => setPage(Math.min(lastPage, currentPage + 1))}
            />
          )}
        </CardContent>
      </Card>

      <LanguageEditor
        title={creating ? t('languages.editor.newLanguage') : selected ? t(canWrite ? 'languages.editor.editTitle' : 'editor.viewTitle', { code: selected.code }) : t('languages.editor.title')}
        form={form}
        setForm={setForm}
        languages={rows}
        countries={countries}
        selected={selected}
        firstFieldRef={firstFieldRef}
        lockedCode={!creating}
        canWrite={canWrite}
        disabled={!creating && !selected}
        saving={saving}
        assocSaving={assocSaving}
        onSubmit={() => void save()}
        onCancel={() => {
          setCreating(false);
          setSelected(null);
        }}
        onSetAssociation={setAssociation}
        onMakePrimary={makePrimary}
      />
      {confirmDialog}
    </div>
  );
}

function LanguageEditor({
  title,
  form,
  setForm,
  languages,
  countries,
  selected,
  firstFieldRef,
  lockedCode,
  canWrite,
  disabled,
  saving,
  assocSaving,
  onSubmit,
  onCancel,
  onSetAssociation,
  onMakePrimary,
}: {
  title: string;
  form: LanguageFormState;
  setForm: (value: LanguageFormState) => void;
  languages: DictionaryLanguage[];
  countries: Country[];
  selected: DictionaryLanguage | null;
  /** The code field — focused when the header's Add opens the editor (#1562). */
  firstFieldRef: RefObject<HTMLInputElement | null>;
  lockedCode: boolean;
  /**
   * Issue #3238 — whether the operator holds `dictionary.write`. Without it every
   * field is read-only (a text field stays focusable; a select or a checkbox,
   * which has no read-only state, is disabled), and there is no Save.
   */
  canWrite: boolean;
  disabled: boolean;
  saving: boolean;
  assocSaving: string | null;
  onSubmit: () => void;
  onCancel: () => void;
  onSetAssociation: (
    language: DictionaryLanguage,
    countryCode: string,
    enabled: boolean,
  ) => Promise<void>;
  onMakePrimary: (language: DictionaryLanguage, countryCode: string) => Promise<void>;
}): ReactNode {
  const t = useTranslation('dictionaries');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (canWrite) onSubmit();
  };

  return (
    <Card className="xl:sticky xl:top-4 xl:self-start">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {disabled ? (
          <p className="text-sm text-muted-foreground">
            {canWrite ? t('languages.editor.selectHint') : t('editor.selectHintReadOnly')}
          </p>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <FormField label={t('field.code')}>
              <Input
                ref={firstFieldRef}
                value={form.code}
                readOnly={lockedCode || !canWrite}
                placeholder="en-US"
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                required
              />
            </FormField>
            <FormField label={t('field.label')}>
              <Input
                readOnly={!canWrite}
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                required
              />
            </FormField>
            <FormField label={t('field.nativeLabel')}>
              <Input
                readOnly={!canWrite}
                value={form.nativeLabel}
                onChange={(e) => setForm({ ...form, nativeLabel: e.target.value })}
                required
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t('field.fallback')}>
                <Select
                  disabled={!canWrite}
                  value={form.fallbackCode}
                  onChange={(e) => setForm({ ...form, fallbackCode: e.target.value })}
                >
                  <option value="">{t('option.none')}</option>
                  {languages
                    .filter((language) => language.code !== form.code)
                    .map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.code} — {language.label}
                      </option>
                    ))}
                </Select>
              </FormField>
              <FormField label={t('field.sortOrder')}>
                <Input
                  readOnly={!canWrite}
                  type="number"
                  value={form.sortOrder}
                  onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })}
                />
              </FormField>
            </div>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  disabled={!canWrite}
                  checked={form.isRtl}
                  onChange={(e) => setForm({ ...form, isRtl: e.target.checked })}
                />
                {t('field.rtl')}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  disabled={!canWrite}
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                />
                {t('field.active')}
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t pt-4">
              <Button type="button" variant="outline" onClick={onCancel}>
                {canWrite ? t('action.cancel') : t('action.close')}
              </Button>
              {canWrite ? (
                <Button type="submit" disabled={saving} aria-busy={saving}>
                  {t('action.save')}
                </Button>
              ) : null}
            </div>

            {selected ? (
              <div className="border-t pt-4">
                <div className="mb-2 text-sm font-medium">{t('languages.editor.associatedCountries')}</div>
                <div className="max-h-72 space-y-2 overflow-auto rounded-md border p-2">
                  {countries.map((country) => {
                    const checked = selected.countries.includes(country.code);
                    return (
                      <div key={country.code} className="flex items-center justify-between gap-2">
                        <label className="flex min-w-0 items-center gap-2 text-sm">
                          <Checkbox
                            checked={checked}
                            disabled={!canWrite || assocSaving === country.code}
                            onChange={(e) =>
                              void onSetAssociation(selected, country.code, e.target.checked)
                            }
                          />
                          <span className="truncate">
                            <span className="font-mono text-xs">{country.code}</span> {country.label}
                          </span>
                        </label>
                        {canWrite ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!checked || assocSaving === country.code}
                            aria-label={t('action.makePrimaryNamed', { country: country.label })}
                            onClick={() => void onMakePrimary(selected, country.code)}
                          >
                            {t('action.makePrimary')}
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <TranslationsDrawer
              entryType="language"
              entryCode={lockedCode ? form.code : null}
              languages={languages}
              canWrite={canWrite}
            />
          </form>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The countries a language is used in: the first few as chips, the rest as a
 * count that names them on hover and to a screen reader.
 */
function CountryChips({
  codes,
  labels,
}: {
  codes: readonly string[];
  labels: ReadonlyMap<string, string>;
}): ReactNode {
  const t = useTranslation('dictionaries');
  if (codes.length === 0) {
    return <span className="text-xs text-muted-foreground">{t('languages.countries.none')}</span>;
  }
  const shown = codes.slice(0, VISIBLE_COUNTRY_CHIPS);
  const folded = codes.slice(VISIBLE_COUNTRY_CHIPS);
  const foldedNames = folded
    .map((code) => (labels.has(code) ? `${code} — ${labels.get(code)}` : code))
    .join(', ');
  return (
    <span className="flex flex-wrap items-center gap-1">
      {shown.map((code) => (
        <Badge key={code} variant="outline" className="font-mono" title={labels.get(code) ?? code}>
          {code}
        </Badge>
      ))}
      {folded.length > 0 ? (
        <Badge variant="secondary" title={foldedNames} aria-label={foldedNames}>
          {t('languages.countries.more', { count: folded.length })}
        </Badge>
      ) : null}
    </span>
  );
}

function nextSortOrder(rows: Array<{ sortOrder: number }>): number {
  return rows.reduce((max, row) => Math.max(max, row.sortOrder), 0) + 10;
}

async function loadTranslationCompleteness(
  entryType: 'language',
  entryCodes: string[],
  languages: DictionaryLanguage[],
): Promise<Record<string, boolean>> {
  const activeLanguageCodes = languages.filter((language) => language.isActive).map((language) => language.code);
  const pairs = await Promise.all(
    entryCodes.map(async (code) => {
      const res = await dictionaryClient.listTranslations(entryType, code);
      const translated = new Set(res.data.map((row) => row.languageCode));
      return [code, activeLanguageCodes.every((languageCode) => translated.has(languageCode))] as const;
    }),
  );
  return Object.fromEntries(pairs);
}
