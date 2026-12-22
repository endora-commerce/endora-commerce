import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Info, RotateCw } from 'lucide-react';
import type { AdminFilterLandingPage, AdminZoneProps, FilterLandingPageValidateResponse } from '@endora-commerce/contracts';
import { ApiError, readReturnTo, useAuth, useDerivedKey, useDetailResource, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, DetailSkeleton, EditorSection, FormField, Input, PageHeader, Select, Switch, TabPanel } from '@endora-commerce/admin-kit/ui';
import {
  CategorySelect,
  ContentLanguageTabs,
  DetailHeaderActions,
  RowActionMenuItem,
  StickyFormActions,
  useBreadcrumbTrail,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { useAdminZone } from '@endora-commerce/admin-kit/zones';
import { FilterRows } from '../components/FilterRows.js';
import { VersionPanel, type ContentSlot } from '../components/VersionPanel.js';
import { createLandingPage, deleteLandingPage, getChannel, getLandingPage, updateLandingPage, validateLandingPage } from '../lib/api.js';
import {
  EMPTY_DRAFT,
  checkRequest,
  clientProblems,
  createBody,
  documentsOf,
  draftOf,
  draftSignature,
  emptyVersion,
  updateBody,
  type ClientProblem,
  type LandingDraft,
  type VersionDocuments,
  type VersionDraft,
} from '../lib/draft.js';
import { placeCheckRefusals, placeSaveError, refusalMessage, type PlacedRefusal, type RefusalPlace, type VersionField } from '../lib/refusals.js';
import { LIST_PATH, type LandingNoticeState } from '../lib/routes.js';
import { useLandingReferences } from '../lib/use-references.js';

/**
 * `specs/218-filter-landing-pages/` T033 (US5, FR-001 – FR-005, FR-041) — the landing page editor.
 *
 * One draft, one save: `POST`, or `PUT` with the version that was read; a conflict offers to read
 * the page again. The live check (`POST …/validate`) runs once per settled change of what it
 * judges — the documents are never sent and a canvas edit does not re-run it — and an answer to an
 * older draft is dropped. Each refusal, of the check or of the save, is shown under the input it
 * concerns (`field`), naming the holding page where the server names it.
 *
 * Not in this release (tasks.md T031): the confirmation of an address a redirect rule answers (the
 * server's `428`) and the automatic redirect of a changed or deleted address arrive with PR-6, so
 * this screen says what is true today — the old address answers "not found" — and promises
 * nothing more. There is no undo for landing pages.
 */

const DEFAULT_CHECK_DELAY_MS = 400;
type ZoneProps = AdminZoneProps<'filter_landing_page.content.editor'>;
type CheckAnswer = FilterLandingPageValidateResponse['data'];

interface CheckState {
  /** The request the answer belongs to. */
  readonly key: string;
  readonly languages: readonly string[];
  readonly answer: CheckAnswer;
}

export interface FilterLandingPageEditorProps {
  /** The pause after an edit before the live check runs; tests pass `0`. */
  readonly checkDelayMs?: number;
}

export function FilterLandingPageEditor({ checkDelayMs = DEFAULT_CHECK_DELAY_MS }: FilterLandingPageEditorProps) {
  const t = useTranslation('filter_landing_pages');
  const tc = useTranslation('core');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('filter_landing_pages:write');
  const { id: routeId } = useParams<{ id: string }>();
  const editing = routeId !== undefined;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirmDialog();
  const returnTo = readReturnTo(searchParams);
  const listPath = returnTo !== null && returnTo.startsWith(LIST_PATH) ? returnTo : LIST_PATH;
  const backToList = (state: LandingNoticeState): void => {
    void navigate(listPath, { replace: true, state });
  };

  const resource = useDetailResource<AdminFilterLandingPage>(routeId ?? '', () => (routeId === undefined ? Promise.resolve(null) : getLandingPage(routeId)));
  const stored = editing ? resource.data : null;
  const initialLoading = editing && (resource.initialLoading || (resource.data === null && resource.error === null));

  const [draft, setDraft] = useState<LandingDraft>(EMPTY_DRAFT);
  const [baseline, setBaseline] = useState<LandingDraft>(EMPTY_DRAFT);
  // The Page Builder documents, by language: kept apart from the draft so a canvas edit neither
  // re-renders the form for nothing nor re-runs the check.
  const documents = useRef<Map<string, VersionDocuments>>(new Map());
  const [documentsDirty, setDocumentsDirty] = useState(false);
  const [seedRevision, setSeedRevision] = useState(0);
  const [activeLanguage, setActiveLanguage] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckState | null>(null);
  const [checkStatus, setCheckStatus] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [saving, setSaving] = useState(false);
  const [saveRefusal, setSaveRefusal] = useState<PlacedRefusal | null>(null);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [problems, setProblems] = useState<ClientProblem[] | null>(null);
  const [channelLanguages, setChannelLanguages] = useState<{ channelId: string; languages: string[]; defaultLanguage: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  const { language: adminLanguage } = useTranslationContext();
  const references = useLandingReferences(adminLanguage);

  // A read of the stored page — the first one, or a reload after a conflict — becomes the draft.
  const [syncedFrom, setSyncedFrom] = useState<AdminFilterLandingPage | null>(null);
  if (stored !== null && stored !== syncedFrom) {
    const next = draftOf(stored);
    setSyncedFrom(stored);
    setDraft(next);
    setBaseline(next);
    documents.current = documentsOf(stored);
    setDocumentsDirty(false);
    setSeedRevision((revision) => revision + 1);
    setSaveRefusal(null);
    setSaveFailed(null);
    setProblems(null);
    setActiveLanguage((current) => (current !== null && next.versions.some((v) => v.languageCode === current) ? current : (next.versions[0]?.languageCode ?? null)));
  }

  const title = editing ? (canWrite ? t('pages.edit.title') : t('pages.view.title')) : t('pages.new.title');
  useBreadcrumbTrail([{ label: editing ? (stored?.code ?? title) : title }]);

  // The channel's languages, in its order: what a version may be written in.
  const channel = references.channels.find((candidate) => candidate.id === draft.salesChannelId);
  const channelCode = channel?.code ?? null;
  useEffect(() => {
    if (channelCode === null || draft.salesChannelId === '') return undefined;
    let live = true;
    const channelId = draft.salesChannelId;
    getChannel(channelCode)
      .then((detail) => live && setChannelLanguages({ channelId, languages: detail.languages, defaultLanguage: detail.defaultLanguage }))
      .catch(() => live && setChannelLanguages(null));
    return () => {
      live = false;
    };
  }, [channelCode, draft.salesChannelId]);
  const offered = channelLanguages !== null && channelLanguages.channelId === draft.salesChannelId ? channelLanguages : null;

  // A new page opens with a version in the channel's default language.
  useEffect(() => {
    if (editing || offered === null || draft.versions.length > 0) return;
    const first = offered.languages.includes(offered.defaultLanguage) ? offered.defaultLanguage : offered.languages[0];
    if (first === undefined) return;
    setDraft((current) => ({ ...current, versions: [emptyVersion(first)] }));
    setActiveLanguage(first);
  }, [editing, offered, draft.versions.length]);

  const tabLanguages = useMemo(() => {
    const list = [...(offered?.languages ?? [])];
    for (const version of draft.versions) {
      if (!list.some((code) => code.toLowerCase() === version.languageCode.toLowerCase())) list.push(version.languageCode);
    }
    return list;
  }, [offered, draft.versions]);
  const shownLanguage = activeLanguage !== null && tabLanguages.includes(activeLanguage) ? activeLanguage : (tabLanguages[0] ?? null);

  // The code of a new page follows the first version's heading until it is typed.
  const codeKey = useDerivedKey({
    source: draft.versions[0]?.heading ?? '',
    value: draft.code,
    onChange: (code) => setDraft((current) => ({ ...current, code })),
    enabled: !editing && canWrite,
    maxLength: 64,
  });

  // The live check.
  const request = useMemo(() => checkRequest(draft, editing ? (routeId ?? null) : null), [draft, editing, routeId]);
  const requestKey = request === null ? null : JSON.stringify(request.body);
  const checkReady = !initialLoading && (!editing || syncedFrom !== null);
  const requestRef = useRef(request);
  requestRef.current = request;
  useEffect(() => {
    if (!checkReady || requestKey === null) {
      setCheckStatus('idle');
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const sent = requestRef.current;
      if (sent === null) return;
      setCheckStatus('running');
      validateLandingPage(sent.body, controller.signal)
        .then((answer) => {
          if (controller.signal.aborted) return;
          setCheck({ key: requestKey, languages: sent.languages, answer });
          setCheckStatus('done');
        })
        .catch(() => {
          // A failed check says nothing about the page: never "no problems". The save still checks.
          if (controller.signal.aborted) return;
          setCheckStatus('failed');
        });
    }, checkDelayMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [checkReady, requestKey, checkDelayMs]);
  const current = check !== null && check.key === requestKey ? check : null;

  // Every refusal on screen, placed: the current check's, the save's, and the form's own.
  const refusals: PlacedRefusal[] = useMemo(() => {
    const placed = current === null ? [] : placeCheckRefusals(current.answer.refusals, current.languages);
    return saveRefusal === null ? placed : [...placed, saveRefusal];
  }, [current, saveRefusal]);
  const messagesAt = (match: (place: RefusalPlace) => boolean): string | undefined => {
    const messages = new Set<string>();
    for (const refusal of refusals) if (refusal.place !== null && match(refusal.place)) messages.add(refusalMessage(t, refusal));
    return messages.size === 0 ? undefined : [...messages].join(' ');
  };
  const problemAt = (match: (problem: ClientProblem) => boolean): string | undefined => {
    const found = problems?.find(match);
    return found === undefined ? undefined : t(found.key);
  };
  const pageError = (field: 'salesChannelId' | 'categoryId' | 'code' | 'filters' | 'position'): string | undefined =>
    joinErrors(problemAt((p) => p.kind === 'page' && p.field === field), messagesAt((place) => place.kind === 'page' && place.field === field));
  const versionError = (languageCode: string) => (field: VersionField): string | undefined =>
    joinErrors(
      problemAt((p) => p.kind === 'version' && p.languageCode === languageCode && p.field === field),
      messagesAt((place) => place.kind === 'version' && place.field === field && place.languageCode.toLowerCase() === languageCode.toLowerCase()),
    );
  const formRefusals = refusals.filter((refusal) => refusal.place === null);
  const languagesWithRefusals = [
    ...new Set([
      ...refusals.flatMap((r) => (r.place?.kind === 'version' ? [r.place.languageCode] : [])),
      ...(problems ?? []).flatMap((p) => (p.kind === 'version' ? [p.languageCode] : [])),
    ]),
  ].filter((code) => code !== shownLanguage);
  const warnings = current?.answer.warnings ?? [];
  const languagesWithWarnings = [...new Set(warnings.map((w) => w.languageCode))].filter((code) => code !== shownLanguage && !languagesWithRefusals.includes(code));

  // The zone: one props object per language and area, stable between edits.
  const zoneProbe = useMemo(
    (): ZoneProps => ({ landingPageId: routeId ?? null, slot: 'intro', language: shownLanguage ?? '', data: null, onChange: () => undefined }),
    [routeId, shownLanguage],
  );
  const hasEditor = useAdminZone('filter_landing_page.content.editor', zoneProbe).length > 0;
  const zoneProps = useMemo((): Record<ContentSlot, ZoneProps> | null => {
    if (!hasEditor || shownLanguage === null) return null;
    const language = shownLanguage;
    const seeded = documents.current.get(language);
    const of = (slot: ContentSlot): ZoneProps => ({
      landingPageId: routeId ?? null,
      slot,
      language,
      data: seeded?.[slot] ?? null,
      onChange: (data: unknown): void => {
        const entry = documents.current.get(language) ?? { intro: null, footer: null };
        documents.current.set(language, { ...entry, [slot]: data });
        setDocumentsDirty(true);
      },
    });
    return { intro: of('intro'), footer: of('footer') };
    // `seedRevision` re-seeds after a reload; the documents are read through the ref on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasEditor, shownLanguage, routeId, seedRevision]);

  const dirty = draftSignature(draft) !== draftSignature(baseline) || documentsDirty;
  useUnsavedChangesPrompt(canWrite && dirty && !saving);

  // A refused save sends focus to the first input that says why, once it is enabled again.
  useEffect(() => {
    if (focusRequest === 0 || saving) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest, saving]);

  const setVersion = useCallback((languageCode: string, next: Partial<VersionDraft>): void => {
    setDraft((currentDraft) => ({
      ...currentDraft,
      versions: currentDraft.versions.map((version) => (version.languageCode === languageCode ? { ...version, ...next } : version)),
    }));
  }, []);

  const addVersion = (languageCode: string): void => {
    setDraft((currentDraft) => ({ ...currentDraft, versions: [...currentDraft.versions, emptyVersion(languageCode)] }));
  };
  const removeVersion = (languageCode: string): void => {
    setDraft((currentDraft) => ({ ...currentDraft, versions: currentDraft.versions.filter((version) => version.languageCode !== languageCode) }));
    if (documents.current.delete(languageCode)) setDocumentsDirty(true);
  };

  const save = async (): Promise<void> => {
    if (!canWrite || saving) return;
    setSaveRefusal(null);
    setSaveFailed(null);
    const found = clientProblems(draft);
    if (found.length > 0) {
      setProblems(found);
      const inVersion = found.find((problem) => problem.kind === 'version');
      if (found.every((problem) => problem.kind === 'version') && inVersion?.kind === 'version') setActiveLanguage(inVersion.languageCode);
      setFocusRequest((n) => n + 1);
      return;
    }
    setProblems(null);
    const sentLanguages = draft.versions.map((version) => version.languageCode);
    setSaving(true);
    try {
      const saved =
        editing && stored !== null
          ? await updateLandingPage(stored.id, updateBody(draft, documents.current, stored.version))
          : await createLandingPage(createBody(draft, documents.current));
      setDocumentsDirty(false);
      setBaseline(draft);
      backToList({ filterLandingPageNotice: { kind: 'saved', code: saved.code } });
    } catch (error: unknown) {
      const placed = placeSaveError(error, sentLanguages);
      if (placed === null) {
        setSaveFailed(error instanceof ApiError ? error.envelope.error.message : t('form.saveFailed'));
      } else {
        setSaveRefusal(placed);
        if (placed.place?.kind === 'version') setActiveLanguage(placed.place.languageCode);
        setFocusRequest((n) => n + 1);
      }
    } finally {
      setSaving(false);
    }
  };

  const reload = async (): Promise<void> => {
    await resource.refresh();
  };

  const remove = async (): Promise<void> => {
    if (!editing || stored === null) return;
    const paths = stored.languages.flatMap((version) => (version.path !== null && version.servable ? [version.path] : []));
    const ok = await confirm({
      title: t('form.delete.title', { code: stored.code }),
      message: (
        <div className="space-y-2">
          <p>{t('form.delete.confirm')}</p>
          {paths.length === 0 ? (
            <p>{t('form.delete.noAddress')}</p>
          ) : (
            <ul className="space-y-0.5">
              {paths.map((path) => (
                <li key={path}>
                  <code className="break-all font-mono text-xs">{path}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      ),
      confirmLabel: t('form.delete.action'),
      destructive: true,
      action: () => deleteLandingPage(stored.id),
      describeError: (error) => {
        const placed = placeSaveError(error, []);
        return placed === null ? t('form.delete.failed') : refusalMessage(t, placed);
      },
    });
    if (ok) backToList({ filterLandingPageNotice: { kind: 'deleted', code: stored.code } });
  };

  if (initialLoading) {
    return (
      <>
        <PageHeader title={title} />
        <DetailSkeleton tabs={false} />
      </>
    );
  }
  if (editing && resource.data === null) {
    const placed = placeSaveError(resource.error, []);
    return (
      <>
        <PageHeader title={title} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{placed === null ? t('form.loadFailed') : refusalMessage(t, placed)}</span>
            <Button type="button" variant="outline" size="sm" disabled={resource.refreshing} aria-busy={resource.refreshing || undefined} onClick={() => void resource.refresh()}>
              <RotateCw size={14} aria-hidden="true" />
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const disabled = !canWrite || saving;
  const versionConflict = saveRefusal?.code === 'FILTER_LANDING_PAGE_VERSION_CONFLICT';
  const shownVersion = draft.versions.find((version) => version.languageCode === shownLanguage) ?? null;
  const storedVersion = shownVersion === null ? null : (stored?.languages.find((version) => version.languageCode === shownVersion.languageCode) ?? null);
  const checkedPath = (languageCode: string): string | null | undefined => {
    if (current === null) return undefined;
    return current.answer.paths.find((entry) => entry.languageCode === languageCode)?.path ?? null;
  };
  const channelUnknown = draft.salesChannelId !== '' && channel === undefined && references.ready;
  const saveMessage = saveRefusal !== null && saveRefusal.place === null ? refusalMessage(t, saveRefusal) : saveFailed;

  return (
    <>
      <PageHeader
        title={title}
        description={stored?.code}
        actions={
          editing && canWrite ? (
            <DetailHeaderActions moreDisabled={saving}>
              <RowActionMenuItem destructive onSelect={() => void remove()}>
                {t('form.delete.action')}
              </RowActionMenuItem>
            </DetailHeaderActions>
          ) : null
        }
      />
      {canWrite ? null : (
        <Alert live="polite" className="mb-4">
          <Info aria-hidden="true" className="size-4" />
          <AlertDescription>{t('form.readOnly')}</AlertDescription>
        </Alert>
      )}
      {/* Not a <form>: the content zone's canvas renders forms of its own, and a form may not hold one. */}
      <div ref={formRef} className="space-y-6" {...resource.busyProps}>
        <EditorSection title={t('form.section.page')}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label={t('form.field.channel')} required error={pageError('salesChannelId')} hint={editing ? t('form.hint.fixed') : undefined}>
              <Select value={draft.salesChannelId} disabled={disabled || editing} onChange={(event) => setDraft((d) => ({ ...d, salesChannelId: event.target.value, versions: [] }))}>
                <option value="">{t('form.field.channel.placeholder')}</option>
                {references.channels.map((option) => (
                  <option key={option.id} value={option.id}>
                    {references.channelName(option.id)}
                  </option>
                ))}
                {channelUnknown ? <option value={draft.salesChannelId}>{t('list.channelUnknown')}</option> : null}
              </Select>
            </FormField>
            <FormField label={t('form.field.category')} required error={pageError('categoryId')} hint={editing ? t('form.hint.fixed') : undefined}>
              <CategorySelect
                value={draft.categoryId === '' ? null : draft.categoryId}
                onChange={(categoryId) => setDraft((d) => ({ ...d, categoryId: categoryId ?? '' }))}
                ariaLabel={t('form.field.category')}
                placeholder={t('form.field.category.placeholder')}
                disabled={disabled || editing}
              />
            </FormField>
            <FormField label={t('form.field.code')} required error={pageError('code')} hint={t('form.hint.code')}>
              <Input value={draft.code} disabled={disabled} spellCheck={false} maxLength={64} className="font-mono" onChange={codeKey.onChange} onBlur={codeKey.onBlur} />
            </FormField>
            <FormField label={t('form.field.position')} error={pageError('position')} hint={t('form.hint.position')}>
              <Input value={draft.position} disabled={disabled} inputMode="numeric" onChange={(event) => setDraft((d) => ({ ...d, position: event.target.value }))} />
            </FormField>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Switch
              id="filter-landing-page-active"
              checked={draft.isActive}
              disabled={disabled}
              onCheckedChange={(isActive: boolean) => setDraft((d) => ({ ...d, isActive }))}
              aria-describedby="filter-landing-page-active-help"
            />
            <label htmlFor="filter-landing-page-active" className="text-sm font-medium">
              {t('form.field.active')}
            </label>
            <span id="filter-landing-page-active-help" className="text-xs text-muted-foreground">
              {t('form.hint.active')}
            </span>
          </div>
        </EditorSection>

        <EditorSection title={t('form.section.filters')} description={t('filters.hint')}>
          <FilterRows
            rows={draft.filters}
            attributes={references.attributes}
            attributesRead={references.ready}
            disabled={disabled}
            canWrite={canWrite}
            onChange={(filters) => setDraft((d) => ({ ...d, filters }))}
            rowError={(index) => messagesAt((place) => place.kind === 'filter' && place.index === index)}
          />
          {pageError('filters') === undefined ? null : (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {pageError('filters')}
            </p>
          )}
        </EditorSection>

        <EditorSection title={t('form.section.versions')}>
          <div className="space-y-4">
            <CheckStatusLine status={checkStatus} />
            {languagesWithRefusals.length === 0 ? null : (
              <Alert variant="destructive">
                <AlertDescription>{t('check.languagesWithRefusals', { languages: languagesWithRefusals.join(', ') })}</AlertDescription>
              </Alert>
            )}
            {languagesWithWarnings.length === 0 ? null : (
              <Alert variant="warning">
                <AlertDescription>{t('check.languagesWithWarnings', { languages: languagesWithWarnings.join(', ') })}</AlertDescription>
              </Alert>
            )}
            {tabLanguages.length === 0 ? (
              <p className="text-sm text-muted-foreground">{draft.salesChannelId === '' ? t('version.chooseChannel') : t('version.loading')}</p>
            ) : (
              <>
                <ContentLanguageTabs languages={tabLanguages} activeLanguage={shownLanguage} onChange={setActiveLanguage} idBase="filter-landing-page-versions" />
                <TabPanel idBase="filter-landing-page-versions" value={shownLanguage ?? ''} tabIndex={-1} className="pt-4">
                  {shownVersion === null ? (
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground">{t('version.none')}</p>
                      {canWrite && shownLanguage !== null ? (
                        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => addVersion(shownLanguage)}>
                          {t('version.add')}
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <VersionPanel
                      key={shownVersion.languageCode}
                      version={shownVersion}
                      isNew={storedVersion === null}
                      storedSlug={storedVersion?.slug ?? null}
                      storedPath={storedVersion !== null && storedVersion.servable ? storedVersion.path : null}
                      checkedPath={checkedPath(shownVersion.languageCode)}
                      products={current?.answer.matchingProducts?.find((entry) => entry.languageCode === shownVersion.languageCode)}
                      productsUnavailable={current !== null && current.answer.matchingProducts === null}
                      warnings={warnings.filter((warning) => warning.languageCode === shownVersion.languageCode)}
                      disabled={disabled}
                      canWrite={canWrite}
                      canRemove={draft.versions.length > 1}
                      errorOf={versionError(shownVersion.languageCode)}
                      onChange={(next) => setVersion(shownVersion.languageCode, next)}
                      onRemove={() => removeVersion(shownVersion.languageCode)}
                      zoneProps={zoneProps}
                      seedKey={String(seedRevision)}
                    />
                  )}
                </TabPanel>
              </>
            )}
            {formRefusals.length === 0 ? null : (
              <Alert variant="destructive">
                <AlertDescription>
                  <ul className="space-y-1">
                    {formRefusals.map((refusal, index) => (
                      <li key={`${refusal.code}-${index}`}>{refusalMessage(t, refusal)}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </div>
        </EditorSection>

        {canWrite ? (
          <StickyFormActions
            desktop="sticky"
            dirty={dirty}
            primary={
              <Button type="button" disabled={saving} aria-busy={saving || undefined} onClick={() => void save()}>
                {saving ? tc('common.state.saving') : t('form.save')}
              </Button>
            }
            secondary={
              <Button type="button" variant="outline" asChild>
                <Link to={listPath}>{tc('common.action.cancel')}</Link>
              </Button>
            }
            error={
              saveMessage === null && !versionConflict ? null : (
                <div className="space-y-2">
                  {saveMessage === null ? null : <p>{saveMessage}</p>}
                  {versionConflict ? (
                    <Button type="button" variant="outline" size="sm" disabled={resource.refreshing} aria-busy={resource.refreshing || undefined} onClick={() => void reload()}>
                      <RotateCw size={14} aria-hidden="true" />
                      {t('form.reload')}
                    </Button>
                  ) : null}
                </div>
              )
            }
          />
        ) : null}
      </div>
      {confirmDialog}
    </>
  );
}

function joinErrors(...messages: Array<string | undefined>): string | undefined {
  const present = messages.filter((message): message is string => message !== undefined);
  return present.length === 0 ? undefined : present.join(' ');
}

function CheckStatusLine({ status }: { status: 'idle' | 'running' | 'done' | 'failed' }) {
  const t = useTranslation('filter_landing_pages');
  return (
    <p className="min-h-5 text-xs text-muted-foreground" role="status">
      {status === 'running' ? t('check.running') : status === 'failed' ? t('check.failed') : status === 'idle' ? t('check.idle') : null}
    </p>
  );
}
