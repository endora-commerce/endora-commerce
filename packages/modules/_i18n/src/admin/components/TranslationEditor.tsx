import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { RotateCw } from 'lucide-react';
import type {
  PluralCategory,
  TranslationEntry,
  TranslationFinding,
  TranslationForms,
  TranslationLanguageEntry,
  TranslationOverrideIdentity,
} from '@endora-commerce/contracts';
import { ModalDialog, useConfirmDialog, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, FormField, Skeleton, Textarea } from '@endora-commerce/admin-kit/ui';
import {
  deleteTranslationOrphan,
  deleteTranslationOverride,
  getTranslationEntry,
  putTranslationOverride,
  reviewTranslationOverride,
  type TranslationKeyRef,
} from '../api.js';
import {
  editableCategories,
  inheritanceBadgeText,
  overlaySourceBadgeTexts,
  inheritedForms,
  initialForms,
  insertTag,
  insertToken,
  previewCounts,
  sampleValues,
  splitFindings,
  validateForms,
  type ScopeKind,
} from '../lib/editor-model.js';
import { findingMessage, formLabel, type Translate } from '../lib/labels.js';
import { MessagePreview } from './MessagePreview.js';

/**
 * The editor of one key in one language at one scope — a side panel over the
 * list (`ModalDialog`, `placement="end"`), so the operator keeps their place
 * in the filtered list (spec 206 WP-4, FR-022–FR-025, FR-033, FR-044).
 *
 * One field per plural category the language requires, each with its preview;
 * the key's placeholders and tags as chips that insert their tokens; the
 * shared validator's findings before a save, and the server's after one; the
 * English text as the source where the language has none (FR-011); where the
 * text is inherited from; and, per scope, *Revert to default* (instance) or
 * *Reset to inherited* (channel). A *needs review* override shows the default
 * it was translated from beside the current one; an orphaned one can be
 * deleted. Without `translations:write` the panel is read-only.
 */
export interface TranslationEditorProps {
  readonly target: TranslationKeyRef;
  /** The language being edited. */
  readonly language: string;
  /** `instance`, or the id of one sales channel. */
  readonly scope: string;
  /** The channel's name, for the title, when `scope` is a channel (or the orphan's channel). */
  readonly scopeLabel?: string | undefined;
  /**
   * An orphaned override, opened from its list row. The key no longer resolves —
   * no reference, no chain — so there is no entry to read: the panel shows the
   * stored text and, with `translations:write`, deletes it for its own scope.
   * `salesChannelId` is WP-3's `override.salesChannelId` when the list was asked
   * at another scope (every channel's orphans at the instance scope).
   */
  readonly orphan?: OrphanedOverride | undefined;
  /** The translation languages, for their native labels. */
  readonly languages: readonly TranslationLanguageEntry[];
  readonly onClose: () => void;
  /** After any write, so the list can refresh. */
  readonly onChanged: () => void;
}

export interface OrphanedOverride {
  readonly forms: TranslationForms;
  readonly revision: number;
  readonly salesChannelId: string | null;
}

/** An orphan's stored text — one line per form, labelled when it is a plural group. */
function OrphanText({ t, forms }: { t: Translate; forms: TranslationForms }): ReactNode {
  const entries = Object.entries(forms).filter((pair): pair is [string, string] => typeof pair[1] === 'string');
  if (entries.length === 1 && entries[0]![0] === 'other') return <p className="whitespace-pre-wrap break-words">{entries[0]![1]}</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {entries.map(([category, text]) => (
        <div key={category} className="contents">
          <dt className="text-muted-foreground">{formLabel(t, 'plural', category)}</dt>
          <dd className="whitespace-pre-wrap break-words">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; entry: TranslationEntry };

const WRITE_PERMISSION = 'translations:write';

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.envelope.error.message : fallback;
}

function serverFindings(err: unknown): TranslationFinding[] | null {
  if (!(err instanceof ApiError) || err.envelope.error.code !== 'TRANSLATION_OVERRIDE_INVALID') return null;
  const details = (err.envelope.error as { details?: { findings?: TranslationFinding[] } }).details;
  return Array.isArray(details?.findings) ? details.findings : [];
}

/** A finding as the API sends it, without the keys `exactOptionalPropertyTypes` refuses as `undefined`. */
function toFinding(raw: {
  code: TranslationFinding['code'];
  severity: TranslationFinding['severity'];
  form?: string | undefined;
  placeholder?: string | undefined;
  tag?: string | undefined;
}): TranslationFinding {
  return {
    code: raw.code,
    severity: raw.severity,
    ...(raw.form === undefined ? {} : { form: raw.form }),
    ...(raw.placeholder === undefined ? {} : { placeholder: raw.placeholder }),
    ...(raw.tag === undefined ? {} : { tag: raw.tag }),
  };
}

function sameForms(a: Readonly<Record<string, string>>, b: TranslationForms | undefined, categories: readonly string[]): boolean {
  return b !== undefined && categories.every((category) => (a[category] ?? '') === (b[category as PluralCategory] ?? ''));
}

/** A key's texts, one line per form — the source, the inherited text, a previous default. */
function FormsText({ t, entry, forms }: { t: Translate; entry: TranslationEntry; forms: TranslationForms }): ReactNode {
  const entries = Object.entries(forms).filter((pair): pair is [string, string] => typeof pair[1] === 'string');
  if (entry.shape === 'message') return <p className="whitespace-pre-wrap break-words">{forms.other ?? ''}</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {entries.map(([category, text]) => (
        <div key={category} className="contents">
          <dt className="text-muted-foreground">{formLabel(t, entry.shape, category)}</dt>
          <dd className="whitespace-pre-wrap break-words">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function FindingList(props: {
  title: string;
  lines: readonly string[];
  variant: 'destructive' | 'warning';
  summaryRef?: Ref<HTMLDivElement>;
  testId: string;
}): ReactNode {
  const { title, lines, variant, summaryRef, testId } = props;
  if (lines.length === 0) return null;
  return (
    <Alert
      variant={variant}
      ref={summaryRef}
      tabIndex={-1}
      data-testid={testId}
      className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <AlertDescription>
        <p className="font-medium">{title}</p>
        <ul className="mt-1 list-disc ps-5">
          {lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function TranslationEditor(props: TranslationEditorProps): ReactNode {
  const { target, language, scope, scopeLabel, orphan, languages, onClose, onChanged } = props;
  const t = useTranslation('core');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(WRITE_PERMISSION);
  const { confirm, confirmDialog } = useConfirmDialog();

  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [forms, setForms] = useState<Record<string, string>>({});
  /** What the fields opened with — the text a change is measured against. */
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  /** The forms the operator has left; a finding shows on a form once it is left, or after a save was tried. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  /** The text another administrator saved, read when a save answered 409. */
  const [conflictEntry, setConflictEntry] = useState<TranslationEntry | null>(null);
  const [fromServer, setFromServer] = useState<TranslationFinding[] | null>(null);
  const [savedWarnings, setSavedWarnings] = useState<TranslationFinding[]>([]);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fields = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const focused = useRef<string | null>(null);
  const pendingCaret = useRef<{ field: string; caret: number } | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  /** Set by a refused save, together with the refusal, so that only the render that shows it moves focus. */
  const [refusedSave, setRefusedSave] = useState<object | null>(null);
  const focusedFirstField = useRef(false);

  // An orphan is held at its own scope, which may not be the one the list was asked at.
  const salesChannelId = orphan ? orphan.salesChannelId : scope === 'instance' ? null : scope;
  const scopeKind: ScopeKind = salesChannelId === null ? 'instance' : 'channel';
  const languageLabel = languages.find((entry) => entry.code === language)?.nativeLabel ?? language;

  function applyEntry(entry: TranslationEntry, categories: readonly PluralCategory[]): void {
    const opened = initialForms(entry, language, categories);
    setForms(opened);
    setBaseline(opened);
    setTouched(new Set());
    setSubmitted(false);
    setFromServer(null);
    setConflict(false);
    setConflictEntry(null);
    setLoad({ kind: 'ready', entry });
  }

  useEffect(() => {
    if (orphan) return undefined;
    let alive = true;
    setLoad((prev) => (prev.kind === 'ready' ? prev : { kind: 'loading' }));
    getTranslationEntry({ ...target, scope })
      .then((entry) => {
        if (!alive) return;
        const categories = editableCategories(entry.shape, language, entry.perLanguage[language]?.requiredCategories);
        applyEntry(entry, categories);
      })
      .catch((err: unknown) => {
        if (alive) setLoad({ kind: 'error', message: errorMessage(err, t('translations.editor.loadError')) });
      });
    return (): void => {
      alive = false;
    };
    // `target` is compared by its fields: the list hands a fresh object per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [target.surface, target.namespace, target.key, scope, language, reloadKey, t]);

  // A refused save sends focus to the findings above the fields (WCAG 3.3.1).
  useEffect(() => {
    if (refusedSave !== null) summaryRef.current?.focus();
  }, [refusedSave]);

  // A chip moved the caret: put it back in the field once the new value is rendered.
  useLayoutEffect(() => {
    const pending = pendingCaret.current;
    if (pending === null) return;
    pendingCaret.current = null;
    const element = fields.current[pending.field];
    element?.focus();
    element?.setSelectionRange(pending.caret, pending.caret);
  });

  const entry = load.kind === 'ready' ? load.entry : null;
  const state = entry?.perLanguage[language];
  const override = state?.override;
  const categories = useMemo(
    () => (entry ? editableCategories(entry.shape, language, state?.requiredCategories) : []),
    [entry, language, state?.requiredCategories],
  );
  const placeholders = useMemo(() => {
    if (!entry) return [];
    return [...new Set(entry.shape === 'plural' ? [...entry.placeholders, 'count'] : entry.placeholders)];
  }, [entry]);
  const tags = useMemo(() => (entry ? [...new Set(entry.tags)] : []), [entry]);
  const findings = useMemo(
    () => (entry ? validateForms(entry, language, forms) : { errors: [], warnings: [] }),
    [entry, language, forms],
  );
  const inherited = entry ? inheritedForms(entry, language, scopeKind) : undefined;
  const dirty = categories.some((category) => (forms[category] ?? '') !== (baseline[category] ?? ''));

  // The first field takes focus once the text has loaded — the dialog opened on its skeleton.
  useEffect(() => {
    const first = categories[0];
    if (focusedFirstField.current || first === undefined) return;
    const element = fields.current[first];
    if (!element) return;
    focusedFirstField.current = true;
    element.focus();
  });

  const identity = (): TranslationOverrideIdentity => ({
    surface: target.surface,
    namespace: target.namespace,
    key: target.key,
    language,
    salesChannelId,
  });

  const afterWrite = useCallback((): void => {
    onChanged();
    setReloadKey((key) => key + 1);
  }, [onChanged]);

  const setForm = (category: string, value: string): void => {
    setForms((prev) => ({ ...prev, [category]: value }));
    setFromServer(null);
    setSaved(false);
  };

  const insert = (token: { kind: 'placeholder' | 'tag'; value: string }): void => {
    const field = focused.current ?? categories[0];
    if (field === undefined) return;
    const element = fields.current[field];
    const current = forms[field] ?? '';
    const start = element?.selectionStart ?? current.length;
    const end = element?.selectionEnd ?? start;
    const next =
      token.kind === 'placeholder'
        ? insertToken(current, start, end, `{${token.value}}`)
        : insertTag(current, start, end, token.value);
    pendingCaret.current = { field, caret: next.caret };
    setForm(field, next.value);
  };

  /** Resolves `true` when the text was saved — the unsaved-changes guard's *Save and continue* reads it. */
  const save = async (): Promise<boolean> => {
    setSubmitted(true);
    setFailure(null);
    setConflict(false);
    setConflictEntry(null);
    if (findings.errors.length > 0) {
      setRefusedSave({});
      return false;
    }
    setBusy(true);
    try {
      const result = await putTranslationOverride({
        ...identity(),
        forms: Object.fromEntries(categories.map((category) => [category, forms[category] ?? ''])),
        ...(override ? { revision: override.revision } : {}),
      });
      setSavedWarnings(result.warnings.map(toFinding));
      setSaved(true);
      setBaseline(forms);
      afterWrite();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') {
        setConflict(true);
        // Read what the other administrator saved, to show it beside the draft.
        getTranslationEntry({ ...target, scope })
          .then(setConflictEntry)
          .catch(() => undefined);
      } else {
        const refused = serverFindings(err);
        if (refused !== null) {
          setFromServer(refused);
          setRefusedSave({});
        } else setFailure(errorMessage(err, t('translations.editor.saveError')));
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const guard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite ? save : undefined,
    onDiscard: () => setForms(baseline),
  });
  /** Cancel and Escape: ask first when a text was changed. */
  const requestClose = (): void => guard.confirm(onClose);

  /** Replace the draft with what the other administrator saved. */
  const loadCurrent = (): void => {
    if (conflictEntry) {
      applyEntry(conflictEntry, editableCategories(conflictEntry.shape, language, conflictEntry.perLanguage[language]?.requiredCategories));
      return;
    }
    setReloadKey((key) => key + 1);
  };

  const removeOverride = async (): Promise<void> => {
    if (!override) return;
    const action = scopeKind === 'instance' ? 'revert' : 'reset';
    const ok = await confirm({
      title: t(`translations.editor.${action}`),
      message: t(`translations.editor.${action}.confirm`, { language: languageLabel }),
      confirmLabel: t(`translations.editor.${action}`),
      destructive: true,
      action: () => deleteTranslationOverride({ ...identity(), revision: override.revision }),
      describeError: (err) => errorMessage(err, t('translations.editor.saveError')),
    });
    if (ok) afterWrite();
  };

  const review = async (): Promise<void> => {
    if (!override) return;
    setBusy(true);
    setFailure(null);
    try {
      await reviewTranslationOverride({ ...identity(), revision: override.revision });
      afterWrite();
    } catch (err) {
      if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') setConflict(true);
      else setFailure(errorMessage(err, t('translations.editor.saveError')));
    } finally {
      setBusy(false);
    }
  };

  const deleteOrphan = async (): Promise<void> => {
    const ok = await confirm({
      title: t('translations.editor.deleteOrphan'),
      message: t('translations.editor.deleteOrphan.confirm', { language: languageLabel }),
      confirmLabel: t('translations.editor.deleteOrphan'),
      destructive: true,
      action: () => deleteTranslationOrphan(identity()),
      describeError: (err) => errorMessage(err, t('translations.editor.saveError')),
    });
    if (ok) {
      onChanged();
      onClose();
    }
  };

  const context = { shape: entry?.shape ?? 'message', placeholders, tags } as const;
  const visible = (finding: TranslationFinding): boolean =>
    submitted || finding.form === undefined || touched.has(finding.form);
  const shown =
    fromServer !== null
      ? splitFindings(fromServer)
      : { errors: findings.errors.filter(visible), warnings: findings.warnings.filter(visible) };
  const errorLines = shown.errors.map((finding) => findingMessage(t, finding, context));
  /** One form's errors, as its field's error text (`aria-invalid`, `aria-describedby`), without the form prefix. */
  const fieldError = (category: string): string | undefined => {
    const lines = shown.errors
      .filter((finding) => finding.form === category)
      .map((finding) => findingMessage(t, finding, { ...context, shape: 'message' }));
    return lines.length > 0 ? lines.join(' ') : undefined;
  };
  const warningLines = [...shown.warnings, ...(saved ? savedWarnings : [])].map((finding) => findingMessage(t, finding, context));
  const english = entry?.perLanguage.en?.effective ?? entry?.reference.find((r) => r.language === 'en')?.forms;
  const status = override?.status;

  const footer = canWrite && entry ? (
    <>
      {override && status !== 'orphaned' ? (
        <Button type="button" variant="outline" className="me-auto" disabled={busy} onClick={(): void => void removeOverride()}>
          {t(scopeKind === 'instance' ? 'translations.editor.revert' : 'translations.editor.reset')}
        </Button>
      ) : null}
      <span role="status" aria-live="polite" className="self-center text-sm text-muted-foreground">
        {saved ? t('translations.editor.saved') : ''}
      </span>
      <Button type="button" variant="ghost" disabled={busy} onClick={requestClose}>
        {t('translations.editor.cancel')}
      </Button>
      <Button type="button" disabled={busy || status === 'orphaned' || !dirty} onClick={(): void => void save()}>
        {t('translations.editor.save')}
      </Button>
    </>
  ) : (
    <Button type="button" variant="outline" onClick={onClose}>
      {t('translations.editor.close')}
    </Button>
  );

  return (
    <>
      <ModalDialog
        title={t(canWrite ? 'translations.editor.title' : 'translations.editor.titleView', {
          language: languageLabel,
          scope: scopeKind === 'instance' ? t('translations.scope.instance') : (scopeLabel ?? t('translations.scope.channel')),
        })}
        onClose={requestClose}
        busy={busy}
        placement="end"
        widthClassName="max-w-2xl"
        dismissOnScrim={false}
        footer={footer}
      >
        {orphan ? (
          <div className="space-y-5">
            <p className="break-all font-mono text-sm">
              {target.namespace} · {target.key}
            </p>
            <Alert variant="warning">
              <AlertDescription className="space-y-3">
                <p>{t('translations.editor.status.orphaned')}</p>
                {canWrite ? (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={(): void => void deleteOrphan()}>
                    {t('translations.editor.deleteOrphan')}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
            <section className="space-y-1 text-sm">
              <h3 className="font-medium">{t('translations.editor.storedText')}</h3>
              <OrphanText t={t} forms={orphan.forms} />
            </section>
          </div>
        ) : load.kind === 'loading' ? (
          <div className="space-y-3" aria-busy="true">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : load.kind === 'error' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>{load.message}</span>
              <Button type="button" variant="outline" size="sm" onClick={(): void => setReloadKey((key) => key + 1)}>
                <RotateCw aria-hidden="true" />
                {t('translations.editor.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : entry ? (
          <div className="space-y-5">
            <div className="space-y-1">
              <p className="break-all font-mono text-sm">
                {entry.namespace} · {entry.key}
              </p>
              <div className="flex flex-wrap gap-1">
                {entry.shape === 'plural' ? <Badge variant="secondary">{t('translations.shape.plural')}</Badge> : null}
                {entry.source === 'overlay'
                  ? overlaySourceBadgeTexts(t, entry.overlayModuleIds).map((label) => (
                      <Badge key={label} variant="secondary">
                        {label}
                      </Badge>
                    ))
                  : null}
              </div>
            </div>

            <FindingList
              title={t('translations.editor.findings.errors')}
              lines={errorLines}
              variant="destructive"
              summaryRef={summaryRef}
              testId="translation-findings-errors"
            />
            <FindingList
              title={t('translations.editor.findings.warnings')}
              lines={warningLines}
              variant="warning"
              testId="translation-findings-warnings"
            />

            {scopeKind === 'channel' ? (
              <Alert>
                <AlertDescription>{t('translations.scope.channelNote')}</AlertDescription>
              </Alert>
            ) : null}
            {language === 'en' ? (
              <Alert>
                <AlertDescription>{t('translations.editor.englishNote')}</AlertDescription>
              </Alert>
            ) : null}
            {!canWrite ? (
              <Alert>
                <AlertDescription>{t('translations.editor.readOnly')}</AlertDescription>
              </Alert>
            ) : null}

            {status === 'base_changed' ? (
              <Alert variant="warning">
                <AlertDescription className="space-y-3">
                  <p>{t('translations.editor.status.base_changed')}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {state?.previousBase ? (
                      <section>
                        <h3 className="text-sm font-medium">{t('translations.editor.previousBase')}</h3>
                        <FormsText t={t} entry={entry} forms={state.previousBase} />
                      </section>
                    ) : null}
                    {inherited ? (
                      <section>
                        <h3 className="text-sm font-medium">{t('translations.editor.currentBase')}</h3>
                        <FormsText t={t} entry={entry} forms={inherited.forms} />
                      </section>
                    ) : null}
                  </div>
                  {canWrite ? (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={(): void => void review()}>
                      {t('translations.editor.review')}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            {status === 'incompatible' ? (
              <Alert variant="destructive" live="off">
                <AlertDescription>{t('translations.editor.status.incompatible')}</AlertDescription>
              </Alert>
            ) : null}
            {status === 'orphaned' ? (
              <Alert variant="warning">
                <AlertDescription className="space-y-3">
                  <p>{t('translations.editor.status.orphaned')}</p>
                  {canWrite ? (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={(): void => void deleteOrphan()}>
                      {t('translations.editor.deleteOrphan')}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            {language !== 'en' && english ? (
              <section className="space-y-1 text-sm">
                <h3 className="font-medium">{t('translations.editor.source')}</h3>
                <FormsText t={t} entry={entry} forms={english} />
              </section>
            ) : null}
            {status !== 'base_changed' && inherited ? (
              <section className="space-y-1 text-sm">
                <h3 className="flex flex-wrap items-center gap-2 font-medium">
                  {t('translations.editor.inherits')}
                  <Badge variant="outline">{inheritanceBadgeText(t, inherited, language)}</Badge>
                </h3>
                <FormsText t={t} entry={entry} forms={inherited.forms} />
                {override && sameForms(forms, inherited.forms, categories) ? (
                  <p className="text-muted-foreground">{t('translations.editor.matchesInherited')}</p>
                ) : null}
              </section>
            ) : null}

            {conflict ? (
              <Alert variant="destructive" data-testid="translation-conflict">
                <AlertDescription className="space-y-3">
                  <p>{t('translations.editor.conflict')}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <section>
                      <h3 className="text-sm font-medium">{t('translations.editor.conflict.yours')}</h3>
                      <FormsText t={t} entry={entry} forms={forms} />
                    </section>
                    {conflictEntry ? (
                      <section>
                        <h3 className="text-sm font-medium">{t('translations.editor.conflict.theirs')}</h3>
                        <FormsText
                          t={t}
                          entry={entry}
                          forms={conflictEntry.perLanguage[language]?.override?.forms ?? conflictEntry.perLanguage[language]?.effective ?? {}}
                        />
                      </section>
                    ) : null}
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={loadCurrent}>
                    {t('translations.editor.conflict.reload')}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {canWrite && (placeholders.length > 0 || tags.length > 0) ? (
              <div role="group" aria-label={t('translations.editor.insert')} className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">{t('translations.editor.insert')}</span>
                {placeholders.map((name) => (
                  <Button
                    key={`p-${name}`}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="font-mono"
                    aria-label={t('translations.editor.insertPlaceholder', { name: `{${name}}` })}
                    // Keep the caret where it is: the field stays the one the token goes into.
                    onMouseDown={(event): void => event.preventDefault()}
                    onClick={(): void => insert({ kind: 'placeholder', value: name })}
                  >
                    {`{${name}}`}
                  </Button>
                ))}
                {tags.map((tag) => (
                  <Button
                    key={`t-${tag}`}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="font-mono"
                    aria-label={t('translations.editor.insertTag', { tag: `<${tag}>` })}
                    onMouseDown={(event): void => event.preventDefault()}
                    onClick={(): void => insert({ kind: 'tag', value: tag })}
                  >
                    {`<${tag}>`}
                  </Button>
                ))}
              </div>
            ) : null}

            {entry.shape === 'plural' && categories.length === 1 ? (
              <p className="text-sm text-muted-foreground">{t('translations.editor.singleForm')}</p>
            ) : null}

            <div className="space-y-4">
              {(entry.shape === 'plural' ? previewCounts(language, categories) : categories.map((category) => ({ category, examples: [] as number[] }))).map(
                ({ category, examples }) => {
                  const value = forms[category] ?? '';
                  const count = examples[0];
                  return (
                    <div key={category} className="space-y-1">
                      <FormField
                        label={formLabel(t, entry.shape, category)}
                        error={fieldError(category)}
                        {...(examples.length > 0
                          ? { hint: t('translations.editor.form.examples', { counts: examples.map((n) => new Intl.NumberFormat(language).format(n)).join(', ') }) }
                          : {})}
                      >
                        <Textarea
                          ref={(element): void => {
                            fields.current[category] = element;
                          }}
                          rows={entry.shape === 'plural' ? 2 : 3}
                          value={value}
                          readOnly={!canWrite}
                          // Read-only reads as text, not as a field to type in (ScopedField's inherited style).
                          {...(canWrite ? {} : { className: 'cursor-default border-dashed bg-secondary text-muted-foreground' })}
                          lang={language}
                          onFocus={(): void => {
                            focused.current = category;
                          }}
                          onBlur={(): void => setTouched((prev) => new Set(prev).add(category))}
                          onChange={(event): void => setForm(category, event.target.value)}
                        />
                      </FormField>
                      <p className="text-sm">
                        <span className="text-muted-foreground">{t('translations.editor.preview')} </span>
                        <span data-testid="translation-preview" lang={language}>
                          <MessagePreview text={value} values={sampleValues(placeholders, count, language)} />
                        </span>
                      </p>
                    </div>
                  );
                },
              )}
            </div>

            {failure ? (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}
      </ModalDialog>
      {confirmDialog}
      {guard.dialog}
    </>
  );
}
