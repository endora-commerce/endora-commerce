import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  channelUrlLanguages,
  type DictionaryCurrenciesPageResponse,
  type DictionaryCurrency,
  type DictionaryLanguage,
  type DictionaryLanguagesPageResponse,
  type SalesChannelDetail,
} from '@endora-commerce/contracts';
import { Link } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { LocalizedTextFields, StickyFormActions, localizedTextToSave, useChannelLanguages, type ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  Checkbox,
  Combobox,
  EditorSection,
  FormField,
  Input,
  Label,
  MultiCombobox,
  type ComboboxOption,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * ChannelIdentityForm — feature 005 / T040.
 *
 * Captures the identity surface of a Sales Channel for both the create
 * page and the edit page. Language and currency scopes are selected from
 * Dictionary entries and submitted as the existing contract arrays.
 *
 * **Languages** and **Currencies** are searchable multi-selects, and the two
 * defaults are searchable single selects over what is currently selected
 * beside them. The Dictionary holds a couple of hundred languages, which is
 * past the point where a list of checkboxes can be scanned (Hick's Law): the
 * operator types a code or a name instead, and reads the selection back as
 * chips rather than hunting for ticks in a scroll box.
 *
 * **A default that leaves the selected set is cleared, never re-pointed.** The
 * form used to promote whichever entry happened to be first, which changes the
 * language a storefront serves at `/` — or the currency it prices in — without
 * the operator having chosen it. Now the default goes empty, the field says
 * why, and the form does not submit until one is picked. Selecting the removed
 * entry again does not restore it either: the form does not remember a choice
 * it has just reported as gone.
 *
 * The display name is edited per language (issue #2601): one field per
 * language this channel or any active channel offers, and per language a name
 * is already stored in; a save keeps every language.
 */

/**
 * List dictionary entries (feature 091, P6).
 *
 * The requests are built here rather than through `dictionaries`' own admin
 * API client: that client is another module's **code**, which is what the
 * cross-module ledger recorded, while `/api/v1/admin/dictionary/*` and the
 * `Dictionary*PageResponse` types are an HTTP path and
 * `@endora-commerce/contracts` types that both sides already compile. That is
 * the exit P2 established and `admin-kit-surface.md` R6 records.
 */
function listDictionary<T>(entry: 'languages' | 'currencies', pageSize: number): Promise<T> {
  const qs = new URLSearchParams();
  qs.set('pageSize', String(pageSize));
  qs.set('sort', 'sortOrder');
  return apiClient.get<T>(`/api/v1/admin/dictionary/${entry}?${qs.toString()}`);
}

export interface ChannelIdentityFormValue {
  code: string;
  /** The name in every language the form holds — the stored ones it does not draw included (#2601). */
  name: Record<string, string>;
  themeCode: string;
  languages: string[];
  defaultLanguage: string;
  currencies: string[];
  defaultCurrency: string;
  active: boolean;
  /**
   * Feature 154 — whether visitors who are not signed in may use the store.
   * Off makes the channel a members-only store: a visitor must sign in, and only
   * customers whose Organization is assigned to the channel get in.
   */
  anonymousAccess: boolean;
  /**
   * Feature 167 — whether the default language carries its path prefix in
   * storefront URLs, like every other channel language always does.
   */
  prefixDefaultLanguage: boolean;
}

export interface ChannelIdentityFormProps {
  mode: 'create' | 'edit';
  initial?: SalesChannelDetail | null;
  /** When true, the code field is read-only (renames possible later via a dedicated dialog). */
  lockCode?: boolean;
  errorMessage?: string | null;
  saving?: boolean;
  /**
   * The operator may only read the channel (no `sales_channels:write`): the
   * URL-prefix switch is shown, disabled (feature 167, US3 #3).
   */
  readOnly?: boolean;
  onSubmit: (value: ChannelIdentityFormValue) => void;
  onCancel?: () => void;
  /**
   * Feature 180, WP-9 — the edit form inside the editor's save session: the unsaved changes of
   * every panel contributed to `sales_channel.editor.after`. Given, the Save button counts them
   * with the form's own ("Save 2 changes") and does nothing while the total is zero. Absent (the
   * create form), Save behaves as it always has.
   */
  participantChangeCount?: number;
  /** Feature 180, WP-9 — the form's own unsaved changes, one per changed field. */
  onChangeCountChange?: (count: number) => void;
  /** Feature 180, WP-9 — the outcome of the last Save, at the top of the form. */
  summary?: ReactNode;
  /**
   * Feature 180 (#407) — the next `initial` is the answer of a write that was not this form's
   * (the header's Deactivate / Re-activate), so it must not cost the operator an unsaved edit: a
   * field the operator changed and that answer did not keeps the operator's value; every other
   * field follows the answer. Absent or false, a new `initial` replaces every field, as after the
   * form's own Save.
   */
  reseedKeepsEdits?: boolean;
  /**
   * Issue #1449 (UX audit DS-19) — what the form's Save also commits, drawn between the
   * identity card and the save bar (the edit page's `sales_channel.editor.after` zone), so the
   * one Save sits after every panel it saves rather than inside the first of them.
   */
  after?: ReactNode;
}

/** Two per-language names hold the same text in the same languages, blanks ignored. */
function sameNames(a: Record<string, string>, b: Record<string, string>): boolean {
  const left = localizedTextToSave(a);
  const right = localizedTextToSave(b);
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

export function ChannelIdentityForm({
  mode,
  initial,
  lockCode = false,
  errorMessage,
  saving = false,
  readOnly = false,
  onSubmit,
  onCancel,
  participantChangeCount,
  onChangeCountChange,
  summary,
  reseedKeepsEdits = false,
  after,
}: ChannelIdentityFormProps): ReactNode {
  const formId = useId();
  const t = useTranslation('sales_channels');
  const tc = useTranslation('core');
  const { tPlural } = useTranslationContext();
  const [code, setCode] = useState(initial?.code ?? '');
  const [name, setName] = useState<Record<string, string>>(() => ({ ...(initial?.name ?? {}) }));
  const [themeCode, setThemeCode] = useState(initial?.themeCode ?? '');
  const [languages, setLanguages] = useState<string[]>(initial?.languages ?? ['en-US']);
  const [defaultLanguage, setDefaultLanguage] = useState(
    initial?.defaultLanguage ?? 'en-US',
  );
  const [currencies, setCurrencies] = useState<string[]>(initial?.currencies ?? ['PLN']);
  const [defaultCurrency, setDefaultCurrency] = useState(
    initial?.defaultCurrency ?? 'PLN',
  );
  const [active, setActive] = useState(initial?.active ?? true);
  const [anonymousAccess, setAnonymousAccess] = useState(initial?.anonymousAccess ?? true);
  const [prefixDefaultLanguage, setPrefixDefaultLanguage] = useState(initial?.prefixDefaultLanguage ?? true);
  const [dictionaryLanguages, setDictionaryLanguages] = useState<DictionaryLanguage[]>([]);
  const [dictionaryCurrencies, setDictionaryCurrencies] = useState<DictionaryCurrency[]>([]);
  const [dictionaryStatus, setDictionaryStatus] = useState<DictionaryStatus>('loading');
  const [dictionaryAttempt, setDictionaryAttempt] = useState(0);

  // Re-seed when the underlying entity changes (a save, an activation), during
  // render rather than from an effect. A passive effect runs after the commit
  // that first shows the form, and an operator's change made in that window was
  // overwritten by it once it ran (issue #764). The state above is already
  // seeded from the `initial` the form mounted with, so only a later entity
  // re-seeds. After a write that was not the form's own (`reseedKeepsEdits`),
  // a field the operator changed and the answer did not is kept (#407).
  const [seededFrom, setSeededFrom] = useState(initial);
  if (initial !== seededFrom) {
    setSeededFrom(initial);
    if (initial) {
      const before = seededFrom;
      const follow = <V,>(
        current: V,
        was: V | undefined,
        now: V,
        same: (a: V, b: V) => boolean = Object.is,
      ): V =>
        reseedKeepsEdits && was !== undefined && !same(current, was) && same(was, now) ? current : now;
      setCode(follow(code, before?.code, initial.code));
      setName(follow(name, before ? { ...before.name } : undefined, { ...initial.name }, sameNames));
      setThemeCode(follow(themeCode, before ? (before.themeCode ?? '') : undefined, initial.themeCode ?? ''));
      setLanguages(follow(languages, before?.languages, initial.languages, sameList));
      setDefaultLanguage(follow(defaultLanguage, before?.defaultLanguage, initial.defaultLanguage));
      setCurrencies(follow(currencies, before?.currencies, initial.currencies, sameList));
      setDefaultCurrency(follow(defaultCurrency, before?.defaultCurrency, initial.defaultCurrency));
      setActive(follow(active, before?.active, initial.active));
      setAnonymousAccess(follow(anonymousAccess, before?.anonymousAccess, initial.anonymousAccess));
      setPrefixDefaultLanguage(
        follow(prefixDefaultLanguage, before?.prefixDefaultLanguage, initial.prefixDefaultLanguage),
      );
    }
  }

  useEffect(() => {
    let cancelled = false;
    setDictionaryStatus('loading');
    void Promise.all([
      listDictionary<DictionaryLanguagesPageResponse>('languages', 250),
      listDictionary<DictionaryCurrenciesPageResponse>('currencies', 250),
    ])
      .then(([languagePage, currencyPage]) => {
        if (cancelled) return;
        setDictionaryLanguages(languagePage.data);
        setDictionaryCurrencies(currencyPage.data);
        setDictionaryStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setDictionaryLanguages([]);
        setDictionaryCurrencies([]);
        setDictionaryStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [dictionaryAttempt]);

  // Only a loaded Dictionary can say a stored code is inactive; while it is
  // loading, or after it failed, a code it has not described is just a code.
  const inactiveSuffix = dictionaryStatus === 'ready' ? t('identity.dictionary.inactive') : null;

  const languageOptions = useMemo(
    () => buildOptions(dictionaryLanguages, languages, inactiveSuffix),
    [dictionaryLanguages, languages, inactiveSuffix],
  );
  const currencyOptions = useMemo(
    () => buildOptions(dictionaryCurrencies, currencies, inactiveSuffix),
    [dictionaryCurrencies, currencies, inactiveSuffix],
  );

  // The defaults are a pure function of the handlers below, not an effect
  // chasing the lists: an effect would also fire on the re-seed above and on
  // every unrelated render, and "the default was cleared" has to be traceable
  // to the one thing the operator did.
  const changeLanguages = (next: string[]): void => {
    setLanguages(next);
    if (!next.includes(defaultLanguage)) setDefaultLanguage('');
  };

  const changeCurrencies = (next: string[]): void => {
    setCurrencies(next);
    if (!next.includes(defaultCurrency)) setDefaultCurrency('');
  };

  // Issue #2601 — the name is written in this channel's languages (as the form holds them), in
  // every active channel's, and in any language it is already stored in. All of them stay
  // editable: an administrator reads a channel by its name in the admin language, whatever
  // languages the channel itself sells in.
  const channelLanguages = useChannelLanguages();
  const nameOffer: ContentLanguageOffer = {
    editable: Array.from(
      new Set([
        ...languages,
        ...(channelLanguages.status === 'ready' ? channelLanguages.languages : []),
        ...Object.keys(seededFrom?.name ?? {}),
      ]),
    ).filter(Boolean),
    outside: [],
    degraded: null,
  };
  const nameGiven = Object.keys(localizedTextToSave(name)).length > 0;

  const languagesMissing = languages.length === 0;
  const currenciesMissing = currencies.length === 0;
  // With nothing selected there is nothing to choose a default from, so the
  // one message shown is the one that can be acted on (the list's own).
  const defaultLanguageMissing = !languagesMissing && !languages.includes(defaultLanguage);
  const defaultCurrencyMissing = !currenciesMissing && !currencies.includes(defaultCurrency);
  const invalid =
    languagesMissing || currenciesMissing || defaultLanguageMissing || defaultCurrencyMissing;

  // Feature 180, WP-9 — the form's own unsaved changes against the channel it was seeded from.
  const hostChangeCount =
    mode === 'edit' && seededFrom
      ? [
          !sameNames(name, seededFrom.name),
          themeCode !== (seededFrom.themeCode ?? ''),
          !sameList(languages, seededFrom.languages),
          defaultLanguage !== seededFrom.defaultLanguage,
          !sameList(currencies, seededFrom.currencies),
          defaultCurrency !== seededFrom.defaultCurrency,
          active !== seededFrom.active,
          anonymousAccess !== seededFrom.anonymousAccess,
          prefixDefaultLanguage !== seededFrom.prefixDefaultLanguage,
        ].filter(Boolean).length
      : 0;
  useEffect(() => {
    onChangeCountChange?.(hostChangeCount);
  }, [hostChangeCount, onChangeCountChange]);

  const inSession = participantChangeCount !== undefined;
  const changeCount = hostChangeCount + (participantChangeCount ?? 0);
  const cannotSubmit = saving || invalid;
  // In the save session Save is inert, not disabled, while there is nothing to save: focus stays
  // on it after it has saved (WCAG 2.4.3), as on the category editor.
  const nothingToSave = inSession && (changeCount === 0 || saving);
  const saveLabel =
    mode === 'create'
      ? t('identity.action.create')
      : inSession && saving
        ? tc('saveSession.action.saving')
        : inSession && changeCount > 0
          ? tPlural('core', 'saveSession.action.count', changeCount)
          : inSession
            ? tc('saveSession.action.save')
            : t('identity.action.save');

  const handleSubmit = useCallback(
    (e: FormEvent): void => {
      e.preventDefault();
      // The submit button is disabled while `invalid`, but a form is also
      // submitted by Enter in a text field and by anything calling `submit()`.
      if (invalid || nothingToSave) return;
      onSubmit({
        code: code.trim(),
        name: localizedTextToSave(Object.fromEntries(Object.entries(name).map(([lang, text]) => [lang, text.trim()]))),
        themeCode: themeCode.trim(),
        languages,
        defaultLanguage: defaultLanguage.trim(),
        currencies,
        defaultCurrency: defaultCurrency.trim(),
        active,
        anonymousAccess,
        prefixDefaultLanguage,
      });
    },
    [
      invalid,
      nothingToSave,
      onSubmit,
      code,
      name,
      themeCode,
      languages,
      defaultLanguage,
      currencies,
      defaultCurrency,
      active,
      anonymousAccess,
      prefixDefaultLanguage,
    ],
  );

  // Feature 167 — the prefixes the storefront will use, derived exactly as the
  // backend derives them, from what the form holds now. A language list the
  // derivation refuses (a case-insensitive duplicate) lists nothing; the
  // dictionary validation answers it on save.
  const urlLanguages = useMemo(() => {
    try {
      return channelUrlLanguages({ languages, defaultLanguage, prefixDefaultLanguage });
    } catch {
      return [];
    }
  }, [languages, defaultLanguage, prefixDefaultLanguage]);

  // Issue #1552 (UX audit SHELL-16) — the URL warning is the consequence of a change, so it is
  // shown only once the URLs the form derives differ from the stored channel's (Signal-to-Noise):
  // a create form has no URLs yet, and an untouched edit form moves none.
  const storedUrlSignature = useMemo(
    () => (mode === 'edit' && seededFrom ? urlSignature(seededFrom) : null),
    [mode, seededFrom],
  );
  const urlsChange =
    storedUrlSignature !== null &&
    urlSignature({ languages, defaultLanguage, prefixDefaultLanguage }) !== storedUrlSignature;

  return (
    <div>
      {/* Issue #1552 (UX audit SHELL-16) — one card, three sections (Common Region, Chunking):
          what the channel is, what it sells in, and how its storefront behaves. The first
          section keeps the card's old title; one name for both modes, since on the create
          screen the page title already says "New sales channel" (issue #1482). */}
      <Card>
        <CardContent>
          {summary}
          <form id={formId} className="space-y-(--section-gap)" onSubmit={handleSubmit}>
            <EditorSection title={t('identity.title.edit')} contentClassName="grid gap-4">
              <FormField
                label={t('identity.code.label')}
                hint={lockCode ? t('identity.code.lockedHelp') : undefined}
              >
                <Input
                  id="sc-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t('identity.code.placeholder')}
                  disabled={lockCode}
                  required
                />
              </FormField>

<LocalizedTextFields
                idBase="sc-name"
                offer={nameOffer}
                values={name}
                // A channel is named in at least one language: the first field asks while none has one.
                requireFirst={!nameGiven}
                onChange={(lang, value): void => setName((previous) => ({ ...previous, [lang]: value }))}
                fieldLabel={(language): string => t('identity.name.labelIn', { language })}
              />

              {/*
                Free text, and never a closed list — feature 102 / D-199.

                The admin and the storefront are separate deployments. Whatever a
                list here showed could only ever be advisory, because the storefront
                is the only thing that knows which themes it has installed, and it
                already answers a wrong value correctly: it renders its own default,
                marks the document `data-theme-requested`, and never rewrites what
                is stored here. A control that *refused* a value would be refusing on
                worse information than the thing that will actually decide.

                `pattern` is the same shape the backend's write schemas validate
                (`themeCodeRe`), so the field refuses a malformed code and accepts
                every well-formed one — including a theme this repository has never
                heard of, which is the whole point.
              */}
              <FormField label={t('identity.theme.label')} hint={t('identity.theme.help')}>
                <Input
                  id="sc-theme"
                  value={themeCode}
                  onChange={(e) => setThemeCode(e.target.value)}
                  placeholder={t('identity.theme.placeholder')}
                  pattern="[a-z][a-z0-9_\-]*"
                  title={t('identity.theme.pattern')}
                />
              </FormField>
            </EditorSection>

            <EditorSection title={t('identity.section.locales')} contentClassName="grid gap-4">
              {dictionaryStatus === 'error' && (
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t('identity.dictionary.loadError')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setDictionaryAttempt((n) => n + 1)}
                    >
                      {t('identity.dictionary.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              <div className="grid items-start gap-2 md:grid-cols-[2fr_1fr]">
                <div className="grid gap-2">
                  <Label id="sc-languages-label" htmlFor="sc-languages">
                    {t('identity.languages.label')}
                  </Label>
                  <MultiCombobox
                    id="sc-languages"
                    ariaLabelledBy="sc-languages-label"
                    ariaDescribedBy={describedBy(languagesMissing && 'sc-languages-error')}
                    invalid={languagesMissing}
                    options={languageOptions.available}
                    value={languages}
                    onChange={changeLanguages}
                    loading={dictionaryStatus === 'loading'}
                    loadingMessage={t('identity.dictionary.loading')}
                    placeholder={t('identity.languages.placeholder')}
                    emptyMessage={
                      languageOptions.available.length === 0
                        ? t('identity.dictionary.empty')
                        : t('identity.languages.noMatches')
                    }
                  />
                  {languagesMissing && (
                    <FieldError id="sc-languages-error">{t('identity.languages.required')}</FieldError>
                  )}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="sc-default-lang">{t('identity.defaultLanguage.label')}</Label>
                  <Combobox
                    id="sc-default-lang"
                    ariaDescribedBy={describedBy(defaultLanguageMissing && 'sc-default-lang-error')}
                    invalid={defaultLanguageMissing}
                    options={languageOptions.selected}
                    value={defaultLanguage === '' ? null : defaultLanguage}
                    onChange={(next) => setDefaultLanguage(next ?? '')}
                    clearable={false}
                    disabled={languagesMissing}
                    placeholder={t('identity.pickOption')}
                    emptyMessage={t('identity.languages.noMatches')}
                  />
                  {defaultLanguageMissing && (
                    <FieldError id="sc-default-lang-error">
                      {t('identity.defaultLanguage.required')}
                    </FieldError>
                  )}
                </div>
              </div>

              <div className="grid items-start gap-2 md:grid-cols-[2fr_1fr]">
                <div className="grid gap-2">
                  <Label id="sc-currencies-label" htmlFor="sc-currencies">
                    {t('identity.currencies.label')}
                  </Label>
                  <MultiCombobox
                    id="sc-currencies"
                    ariaLabelledBy="sc-currencies-label"
                    ariaDescribedBy={describedBy(currenciesMissing && 'sc-currencies-error')}
                    invalid={currenciesMissing}
                    options={currencyOptions.available}
                    value={currencies}
                    onChange={changeCurrencies}
                    loading={dictionaryStatus === 'loading'}
                    loadingMessage={t('identity.dictionary.loading')}
                    placeholder={t('identity.currencies.placeholder')}
                    emptyMessage={
                      currencyOptions.available.length === 0
                        ? t('identity.dictionary.empty')
                        : t('identity.currencies.noMatches')
                    }
                  />
                  {currenciesMissing && (
                    <FieldError id="sc-currencies-error">{t('identity.currencies.required')}</FieldError>
                  )}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="sc-default-curr">{t('identity.defaultCurrency.label')}</Label>
                  <Combobox
                    id="sc-default-curr"
                    ariaDescribedBy={describedBy(defaultCurrencyMissing && 'sc-default-curr-error')}
                    invalid={defaultCurrencyMissing}
                    options={currencyOptions.selected}
                    value={defaultCurrency === '' ? null : defaultCurrency}
                    onChange={(next) => setDefaultCurrency(next ?? '')}
                    clearable={false}
                    disabled={currenciesMissing}
                    placeholder={t('identity.pickOption')}
                    emptyMessage={t('identity.currencies.noMatches')}
                  />
                  {defaultCurrencyMissing && (
                    <FieldError id="sc-default-curr-error">
                      {t('identity.defaultCurrency.required')}
                    </FieldError>
                  )}
                </div>
              </div>
            </EditorSection>

            <EditorSection title={t('identity.section.storefront')} contentClassName="grid gap-4">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="sc-active"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  disabled={initial?.systemDefault === true}
                />
                <Label htmlFor="sc-active" className="cursor-pointer">
                  {t('identity.active')}
                </Label>
                {initial?.systemDefault && (
                  <span className="text-xs text-muted-foreground">
                    {t('identity.cannotDeactivateDefault')}
                  </span>
                )}
              </div>

              {/*
                Feature 154 — the second presence fact about a channel, placed under
                *Active* because it answers the neighbouring question: who may use
                this store. A checkbox rather than a switch because that is what
                *Active* above is, and admin-kit carries no switch primitive; two
                on/off facts of one channel reading differently would be the
                inconsistency. Unlike *Active* it stays editable on the system
                default, which may well be a members-only store.

                The hint is the operator's only warning of the consequences, so it
                is attached to the control rather than left beside it.

                The link answers the question operators bring to this control and
                it does not answer: whether anonymous visitors see prices. That is
                the display-mode chain's `pricing.unauthenticated_display_mode`, per
                channel — the channel's own public flag that once said it is retired
                (issue #492) — so the link names it and goes to where it is set. It
                was a paragraph plus a link; the link alone carries it (#1482).
              */}
              <div className="grid gap-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="sc-anonymous-access"
                    checked={anonymousAccess}
                    onChange={(e) => setAnonymousAccess(e.target.checked)}
                    aria-describedby="sc-anonymous-access-hint sc-anonymous-access-prices-hint"
                  />
                  <Label htmlFor="sc-anonymous-access" className="cursor-pointer">
                    {t('identity.anonymousAccess.label')}
                  </Label>
                </div>
                <p id="sc-anonymous-access-hint" className="text-xs text-muted-foreground">
                  {t('identity.anonymousAccess.hint')}
                </p>
                <p id="sc-anonymous-access-prices-hint" className="text-xs text-muted-foreground">
                  <Link to="/price-lists/display-modes" className="underline underline-offset-2">
                    {t('identity.anonymousAccess.pricesLink')}
                  </Link>
                </p>
              </div>

              {/* Feature 167 (US3) — whether the default language carries its path
                  prefix in storefront URLs. The derived prefix of every channel
                  language is listed under it, recomputed as the languages change, and
                  the warning that the URLs move appears once they would (#1552). */}
              <div className="grid gap-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="sc-prefix-default-language"
                    checked={prefixDefaultLanguage}
                    disabled={readOnly}
                    onChange={(e) => setPrefixDefaultLanguage(e.target.checked)}
                    aria-describedby={describedBy(
                      'sc-prefix-default-language-hint',
                      urlsChange && 'sc-prefix-default-language-warning',
                    )}
                  />
                  <Label htmlFor="sc-prefix-default-language" className="cursor-pointer">
                    {t('identity.prefixDefaultLanguage.label')}
                  </Label>
                </div>
                <p id="sc-prefix-default-language-hint" className="text-xs text-muted-foreground">
                  {t('identity.prefixDefaultLanguage.hint')}
                </p>
                {urlLanguages.length > 0 && (
                  <>
                    <p id="sc-prefix-default-language-prefixes" className="text-xs font-medium">
                      {t('identity.prefixDefaultLanguage.prefixesHeading')}
                    </p>
                    <ul aria-labelledby="sc-prefix-default-language-prefixes" className="grid gap-0.5 text-xs font-mono">
                      {urlLanguages.map((l) => (
                        <li key={l.languageCode}>{`${l.languageCode} → /${l.prefixed ? l.prefix : ''}`}</li>
                      ))}
                    </ul>
                  </>
                )}
                {/* Always mounted, so the warning is announced when a change in another
                    control (the languages picker) makes it appear. */}
                <div role="status">
                  {urlsChange && (
                    <p id="sc-prefix-default-language-warning" className="text-xs font-medium">
                      {t('identity.prefixDefaultLanguage.urlChangeWarning')}
                    </p>
                  )}
                </div>
              </div>
            </EditorSection>
          </form>
        </CardContent>
      </Card>
      {after}
      {/* Issue #1449 (DS-19) — the one Save, after every panel it commits and in view while
          they scroll; it submits the identity form through `form`. A refusal is said beside it. */}
      <StickyFormActions
        desktop="sticky"
        error={errorMessage ?? null}
        secondary={
          onCancel ? (
            <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
              {t('identity.action.cancel')}
            </Button>
          ) : undefined
        }
        primary={
          <Button
            type="submit"
            form={formId}
            disabled={inSession ? invalid : cannotSubmit}
            aria-disabled={nothingToSave || undefined}
            aria-busy={(inSession && saving) || undefined}
            className={inSession ? 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50' : undefined}
          >
            {saveLabel}
          </Button>
        }
      />
    </div>
  );
}

type DictionaryStatus = 'loading' | 'ready' | 'error';

/** Same entries in the same order: the order of a channel's languages is the operator's. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

interface DictionaryRow {
  code: string;
  label: string;
  /** Languages carry the language's own name for itself; currencies do not. */
  nativeLabel?: string;
  isActive: boolean;
}

interface DictionaryOptions {
  /** What the multi-select offers: every active entry, plus whatever is selected. */
  available: ComboboxOption[];
  /** What the default's select offers: the selection, in the order it was made. */
  selected: ComboboxOption[];
}

/**
 * One option per Dictionary entry, labelled `code — name` so that both halves
 * are searchable and both are legible on a chip. A language's own name for
 * itself goes in the description, which the pickers search as well: `Polski`
 * finds `pl-PL — Polish`.
 *
 * A stored code the Dictionary has since deactivated — or no longer carries —
 * stays offered while it is selected, marked with `inactiveSuffix`, so opening
 * the form never drops it and the operator can see why it cannot be re-added.
 */
function buildOptions(
  rows: DictionaryRow[],
  selectedCodes: string[],
  inactiveSuffix: string | null,
): DictionaryOptions {
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const toOption = (code: string): ComboboxOption => {
    const row = byCode.get(code);
    const name = row ? `${code} — ${row.label}` : code;
    const inactive = row ? !row.isActive : true;
    return {
      value: code,
      label: inactive && inactiveSuffix ? `${name} ${inactiveSuffix}` : name,
      ...(row?.nativeLabel && row.nativeLabel !== row.label ? { description: row.nativeLabel } : {}),
    };
  };
  const selected = [...new Set(selectedCodes)];
  return {
    available: [
      ...rows.filter((row) => row.isActive).map((row) => toOption(row.code)),
      ...selected.filter((code) => byCode.get(code)?.isActive !== true).map(toOption),
    ],
    selected: selected.map(toOption),
  };
}

/**
 * The storefront URLs a language set derives, order-free: reordering the channel's languages
 * moves no address, so it is no URL change. A set the derivation refuses (a case-insensitive
 * duplicate) has no URLs, which differs from any stored channel's.
 */
function urlSignature(
  value: Pick<SalesChannelDetail, 'languages' | 'defaultLanguage' | 'prefixDefaultLanguage'>,
): string {
  try {
    return channelUrlLanguages(value)
      .map((l) => `${l.languageCode}=/${l.prefixed ? l.prefix : ''}`)
      .sort()
      .join(' ');
  } catch {
    return '';
  }
}

/** `aria-describedby` from whichever of its parts currently exist. */
function describedBy(...ids: Array<string | false>): string | undefined {
  const present = ids.filter((id): id is string => typeof id === 'string');
  return present.length > 0 ? present.join(' ') : undefined;
}

/**
 * A field's validation message. `role="alert"` because it appears as the
 * consequence of something the operator just did in a *different* control —
 * removing a language is what empties the default — so it has to be announced
 * rather than waited for. The sentence is the carrier; its colour only agrees
 * with it, and the field is marked `aria-invalid` and points here.
 */
function FieldError({ id, children }: { id: string; children: ReactNode }): ReactNode {
  return (
    <p id={id} role="alert" className="text-xs font-medium text-destructive">
      {children}
    </p>
  );
}
