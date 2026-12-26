import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, RotateCw, Trash2, Undo2 } from 'lucide-react';
import type { AdminFilterLandingPage, AdminZoneProps, FilterLandingPageValidateResponse } from '@endora-commerce/contracts';
import { readReturnTo, useAuth, useDerivedKey, useDetailResource, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, DetailSkeleton, EditorSection, FormField, Input, PageHeader, Select, Switch, TabPanel } from '@endora-commerce/admin-kit/ui';
import {
  ContentLanguageTabs,
  DetailHeaderActions,
  RowActionMenuItem,
  StickyFormActions,
  contentLanguageName,
  useBreadcrumbTrail,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { useAdminZone } from '@endora-commerce/admin-kit/zones';
import { FilterRows } from '../components/FilterRows.js';
import { LandingCategorySelect } from '../components/LandingCategorySelect.js';
import { VersionPanel, type ContentSlot, type VersionContent } from '../components/VersionPanel.js';
import { createLandingPage, deleteLandingPage, getLandingPage, updateLandingPage, validateLandingPage } from '../lib/api.js';
import {
  EMPTY_DRAFT,
  checkRequest,
  clientProblems,
  createBody,
  documentsOf,
  draftOf,
  draftSignature,
  emptyVersion,
  offeredVersions,
  sentRowKeys,
  updateBody,
  versionDraftOf,
  versionHasContent,
  type ClientProblem,
  type LandingDraft,
  type VersionDocuments,
  type VersionDraft,
} from '../lib/draft.js';
import {
  errorCodeOf,
  failureMessage,
  placeCheckRefusals,
  placeSaveError,
  placeStands,
  redirectShadowsOf,
  refusalMessage,
  type PageField, type PlacedRefusal,
  type RedirectShadow,
  type RefusalNames,
  type RefusalPlace,
  type VersionField,
} from '../lib/refusals.js';
import { stateLabels, stateReasonLabels, stateTone } from '../lib/labels.js';
import { LIST_PATH, type LandingNoticeState } from '../lib/routes.js';
import { useLandingReferences } from '../lib/use-references.js';

/**
 * `specs/218-filter-landing-pages/` T033 (US5, FR-001 – FR-005, FR-041) — the landing page editor.
 *
 * One draft, one save: `POST`, or `PUT` with the version that was read; a conflict offers to read
 * the page again. The live check (`POST …/validate`) runs once per settled change of what it
 * judges — the documents are never sent and a canvas edit does not re-run it — and an answer to an
 * older draft is dropped. Each refusal, of the check or of the save, is shown under the input it
 * concerns (`field`), naming the holding page where the server names it, until that input changes.
 *
 * T038 (design review): Enter in a single-line field saves, through an empty form the fields and
 * Save are associated with by `form=` — the content canvas renders forms of its own, so the editor
 * cannot be one. The check's last answer stays on screen, busy, while the next one runs, and its
 * outcome is said in a polite status line. One content canvas is mounted at a time, and none for
 * an operator who may not write (a read-only canvas would need the zone contract to carry it, as
 * the category content page would too).
 *
 * A changed address is redirected by URL redirects while that module is on (PR-6, research R-9):
 * the module's address source gives the former address an automatic permanent redirect, and the
 * version panel says so; a deleted page's addresses answer "not found". A save that would give
 * the page an address where a URL redirects rule starts is answered `428` naming the rules
 * (T072/T073); the editor lists them, says what each does there, and sends the same save again with
 * their ids once the operator confirms. There is no undo for landing pages.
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

/** The name of each field of the page as a whole, as its own label has it. */
const PAGE_FIELD_LABELS: Record<Extract<ClientProblem, { kind: 'page' }>['field'], string> = {
  salesChannelId: 'form.field.channel',
  categoryId: 'form.field.category',
  code: 'form.field.code',
  filters: 'form.section.filters',
  position: 'form.field.position',
};

type CheckPhase = 'idle' | 'running' | 'done' | 'failed';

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
  // The empty form every single-line field and Save belong to: Enter in a field submits it.
  const formId = `filter-landing-page-form-${useId().replace(/:/g, '')}`;

  const resource = useDetailResource<AdminFilterLandingPage>(routeId ?? '', () => (routeId === undefined ? Promise.resolve(null) : getLandingPage(routeId)));
  const stored = editing ? resource.data : null;
  const initialLoading = editing && (resource.initialLoading || (resource.data === null && resource.error === null));

  const [draft, setDraft] = useState<LandingDraft>(EMPTY_DRAFT);
  const [baseline, setBaseline] = useState<LandingDraft>(EMPTY_DRAFT);
  // The Page Builder documents, by language: kept apart from the draft so a canvas edit neither
  // re-renders the form for nothing nor re-runs the check. The languages whose documents differ
  // from what was read are the only thing about them that is state.
  const documents = useRef<Map<string, VersionDocuments>>(new Map());
  const [changedDocuments, setChangedDocuments] = useState<ReadonlySet<string>>(() => new Set());
  const [seedRevision, setSeedRevision] = useState(0);
  const [activeLanguage, setActiveLanguage] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<ContentSlot>('intro');
  const [check, setCheck] = useState<CheckState | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A refused save and the form's own refusals, each with the draft it judged: once the input it
  // concerns differs from that draft, it is no longer said.
  const [refusedSave, setRefusedSave] = useState<{ readonly refusal: PlacedRefusal; readonly draft: LandingDraft } | null>(null);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [refusedForm, setRefusedForm] = useState<{ readonly problems: readonly ClientProblem[]; readonly draft: LandingDraft } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const formRef = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  const { language: adminLanguage } = useTranslationContext();
  const references = useLandingReferences(adminLanguage);
  const languageName = (code: string): string => contentLanguageName(code, adminLanguage);
  const names: RefusalNames = {
    attribute: (key) => references.attribute(key)?.label ?? key,
    value: (key, value) => references.attribute(key)?.options.find((option) => option.value === value)?.label ?? value,
  };
  const markDocuments = (language: string, changed: boolean): void =>
    setChangedDocuments((current) => {
      if (current.has(language) === changed) return current;
      const next = new Set(current);
      if (changed) next.add(language);
      else next.delete(language);
      return next;
    });

  // A read of the stored page — the first one, or a reload after a conflict — becomes the draft.
  const [syncedFrom, setSyncedFrom] = useState<AdminFilterLandingPage | null>(null);
  if (stored !== null && stored !== syncedFrom) {
    const next = draftOf(stored);
    setSyncedFrom(stored);
    setDraft(next);
    setBaseline(next);
    documents.current = documentsOf(stored);
    setChangedDocuments(new Set());
    setSeedRevision((revision) => revision + 1);
    setRefusedSave(null);
    setSaveFailed(null);
    setRefusedForm(null);
    setActiveLanguage((current) => (current !== null && next.versions.some((v) => v.languageCode === current) ? current : null));
  }

  const title = editing ? (canWrite ? t('pages.edit.title') : t('pages.view.title')) : t('pages.new.title');
  useBreadcrumbTrail([{ label: editing ? (stored?.code ?? title) : title }]);

  // The channel, with its languages in its order: what a version may be written in.
  const channel = references.channels.find((candidate) => candidate.id === draft.salesChannelId);
  const offered = channel ?? null;
  // Until the channels are first read, a stored page's tabs could only follow the order its versions
  // are stored in, and would move into the channel's order a moment later: they wait instead. A
  // channel list that could not be read leaves the stored order.
  const [channelsSettled, setChannelsSettled] = useState(false);
  if (!channelsSettled && references.read.channels !== 'loading') setChannelsSettled(true);

  // A new page opens with a version in the channel's default language.
  useEffect(() => {
    if (editing || offered === null || draft.versions.length > 0) return;
    const first = offered.languages.includes(offered.defaultLanguage) ? offered.defaultLanguage : offered.languages[0];
    if (first === undefined) return;
    setDraft((current) => ({ ...current, versions: [emptyVersion(first)] }));
    setActiveLanguage(first);
  }, [editing, offered, draft.versions.length]);

  const tabLanguages = useMemo(() => {
    if (!channelsSettled) return [];
    const list = [...(offered?.languages ?? [])];
    for (const version of draft.versions) {
      if (!list.some((code) => code.toLowerCase() === version.languageCode.toLowerCase())) list.push(version.languageCode);
    }
    return list;
  }, [channelsSettled, offered, draft.versions]);
  // Until a tab is chosen: the first language, in the tabs' order, the page has a version in.
  const shownLanguage =
    activeLanguage !== null && tabLanguages.includes(activeLanguage)
      ? activeLanguage
      : (tabLanguages.find((code) => draft.versions.some((version) => version.languageCode === code)) ?? tabLanguages[0] ?? null);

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
    if (!checkReady || requestKey === null) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const sent = requestRef.current;
      if (sent === null) return;
      validateLandingPage(sent.body, controller.signal)
        .then((answer) => {
          if (controller.signal.aborted) return;
          setCheck({ key: requestKey, languages: sent.languages, answer });
        })
        .catch(() => {
          // A failed check says nothing about the page: never "no problems". The save still checks.
          if (controller.signal.aborted) return;
          setFailedKey(requestKey);
        });
    }, checkDelayMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [checkReady, requestKey, checkDelayMs]);
  const current = check !== null && check.key === requestKey ? check : null;
  const checkPhase: CheckPhase = !checkReady || requestKey === null ? 'idle' : current !== null ? 'done' : failedKey === requestKey ? 'failed' : 'running';
  // What the summaries show: the current answer, or the last one while the next is on its way —
  // marked busy, and never while no answer is coming (T038 S2).
  const shownCheck = current ?? (checkPhase === 'running' ? check : null);
  const checkStale = current === null && shownCheck !== null;

  // Every refusal on screen, placed: the current check's, the save's, and the form's own.
  const checkRefusals: PlacedRefusal[] = useMemo(() => (current === null ? [] : placeCheckRefusals(current.answer.refusals, { languages: current.languages, rowKeys: sentRowKeys(draft.filters) })), [current, draft.filters]);
  const saveRefusal = refusedSave !== null && (refusedSave.refusal.place === null || placeStands(refusedSave.refusal.place, refusedSave.draft, draft)) ? refusedSave.refusal : null;
  const problems = refusedForm === null ? [] : refusedForm.problems.filter((problem) => placeStands(problem, refusedForm.draft, draft));
  const refusals: PlacedRefusal[] = useMemo(() => (saveRefusal === null ? checkRefusals : [...checkRefusals, saveRefusal]), [checkRefusals, saveRefusal]);
  const messagesAt = (match: (place: RefusalPlace) => boolean): string | undefined => {
    const messages = new Set<string>();
    for (const refusal of refusals) if (refusal.place !== null && match(refusal.place)) messages.add(refusalMessage(t, refusal, names));
    return messages.size === 0 ? undefined : [...messages].join(' ');
  };
  const problemAt = (match: (problem: ClientProblem) => boolean): string | undefined => {
    const found = problems.find(match);
    return found === undefined ? undefined : t(found.key);
  };
  const pageError = (field: PageField): string | undefined =>
    joinErrors(problemAt((p) => p.kind === 'page' && p.field === field), messagesAt((place) => place.kind === 'page' && place.field === field));
  const versionError = (languageCode: string) => (field: VersionField): string | undefined =>
    joinErrors(
      problemAt((p) => p.kind === 'version' && p.languageCode === languageCode && p.field === field),
      messagesAt((place) => place.kind === 'version' && place.field === field && place.languageCode.toLowerCase() === languageCode.toLowerCase()),
    );
  // A refusal of the page as a whole, found by the check; a save's goes to the save bar.
  const formRefusals = checkRefusals.filter((refusal) => refusal.place === null);
  const languagesWithRefusals = [
    ...new Set([
      ...refusals.flatMap((r) => (r.place?.kind === 'version' ? [r.place.languageCode] : [])),
      ...problems.flatMap((p) => (p.kind === 'version' ? [p.languageCode] : [])),
    ]),
  ].filter((code) => code !== shownLanguage);
  const warnings = shownCheck?.answer.warnings ?? [];
  // What the check does not judge and a save refuses: named beside its outcome, so "no problems" is never
  // said of a page that cannot be saved (issue #3132).
  const unfinished = useMemo(() => clientProblems(draft), [draft]);
  const languagesWithWarnings = [...new Set(warnings.map((w) => w.languageCode))].filter((code) => code !== shownLanguage && !languagesWithRefusals.includes(code));

  // The zone: one props object per language and area, read from the documents when it is mounted.
  const zoneProbe = useMemo(
    (): ZoneProps => ({ landingPageId: routeId ?? null, slot: 'intro', language: shownLanguage ?? '', data: null, onChange: () => undefined }),
    [routeId, shownLanguage],
  );
  const hasEditor = useAdminZone('filter_landing_page.content.editor', zoneProbe).length > 0;
  const zoneProps = useMemo((): ZoneProps | null => {
    if (!hasEditor || !canWrite || shownLanguage === null) return null;
    const language = shownLanguage;
    const slot = activeSlot;
    return {
      landingPageId: routeId ?? null,
      slot,
      language,
      data: documents.current.get(language)?.[slot] ?? null,
      onChange: (data: unknown): void => {
        const entry = documents.current.get(language) ?? { intro: null, footer: null };
        documents.current.set(language, { ...entry, [slot]: data });
        markDocuments(language, true);
        // A refusal of this document is about what it held before this edit.
        setRefusedSave((refused) => {
          const place = refused?.refusal.place;
          const concerned = place?.kind === 'version' && place.languageCode === language && place.field === (slot === 'intro' ? 'introContent' : 'footerContent');
          return concerned ? null : refused;
        });
      },
    };
    // `seedRevision` re-seeds after a reload or a restore; the documents are read through the ref on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasEditor, canWrite, shownLanguage, activeSlot, routeId, seedRevision]);

  const dirty = draftSignature(draft) !== draftSignature(baseline) || changedDocuments.size > 0;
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
    if (documents.current.delete(languageCode)) markDocuments(languageCode, true);
  };
  // A stored version removed in this session comes back as it was read, documents included.
  const restoreVersion = (languageCode: string): void => {
    const read = stored?.languages.find((version) => version.languageCode === languageCode);
    if (stored === null || read === undefined) return;
    const order = stored.languages.map((version) => version.languageCode);
    const rank = (code: string): number => (order.includes(code) ? order.indexOf(code) : order.length);
    setDraft((currentDraft) => ({
      ...currentDraft,
      versions: [...currentDraft.versions.filter((version) => version.languageCode !== languageCode), versionDraftOf(read)].sort((a, b) => rank(a.languageCode) - rank(b.languageCode)),
    }));
    documents.current.set(languageCode, { intro: read.introContent ?? null, footer: read.footerContent ?? null });
    markDocuments(languageCode, false);
    setSeedRevision((revision) => revision + 1);
  };

  // A new page's channel decides its languages: the versions the new channel offers are kept, and
  // the editor asks before any other work is dropped (T038 S6).
  const changeChannel = async (salesChannelId: string): Promise<void> => {
    if (editing) return;
    if (salesChannelId === draftRef.current.salesChannelId) return;
    const languages = references.channels.find((candidate) => candidate.id === salesChannelId)?.languages ?? [];
    const { versions } = draftRef.current;
    const kept = new Set(offeredVersions(versions, languages).map((version) => version.languageCode));
    const lost = versions.filter((version) => !kept.has(version.languageCode) && versionHasContent(version, documents.current.get(version.languageCode)));
    if (lost.length > 0) {
      const ok = await confirm({
        title: t('form.channelChange.title'),
        message: (
          <div className="space-y-2">
            <p>{t('form.channelChange.message')}</p>
            <ul className="list-disc pl-5">
              {lost.map((version) => (
                <li key={version.languageCode}>{languageName(version.languageCode)}</li>
              ))}
            </ul>
          </div>
        ),
        confirmLabel: t('form.channelChange.action'),
        destructive: true,
      });
      if (!ok) return;
    }
    for (const version of versions) {
      if (!kept.has(version.languageCode) && documents.current.delete(version.languageCode)) markDocuments(version.languageCode, false);
    }
    setDraft((currentDraft) => ({ ...currentDraft, salesChannelId, versions: offeredVersions(currentDraft.versions, languages) }));
    setActiveLanguage((currentLanguage) => (currentLanguage !== null && kept.has(currentLanguage) ? currentLanguage : ([...kept][0] ?? null)));
  };

  /**
   * T073 (FR-031) — sends a save; a `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` asks the
   * operator first, in the kit's confirmation, naming each address and whether its URL redirects
   * rule applies always or only when no page is found, as catalog asks for a category key.
   * Confirmed, the same save goes again with those rule ids in `acceptedRedirectWarnings`;
   * cancelled, nothing is written and this answers `null`. Any other refusal is thrown as it came.
   */
  const sendConfirmingShadows = async (send: (accepted: readonly string[]) => Promise<AdminFilterLandingPage>): Promise<AdminFilterLandingPage | null> => {
    let accepted: string[] = [];
    for (;;) {
      try {
        return await send(accepted);
      } catch (error: unknown) {
        const shadows = redirectShadowsOf(error);
        // A refusal naming only rules already accepted is not asked twice.
        if (shadows === null || shadows.every((shadow) => accepted.includes(shadow.ruleId))) throw error;
        const yes = await confirm({
          title: t('form.redirectShadows.title'),
          message: <RedirectShadowList shadows={shadows} />,
          confirmLabel: t('form.redirectShadows.confirm'),
          cancelLabel: t('form.redirectShadows.cancel'),
        });
        if (!yes) return null;
        accepted = [...new Set([...accepted, ...shadows.map((shadow) => shadow.ruleId)])];
      }
    }
  };

  const save = async (): Promise<void> => {
    if (!canWrite || saving) return;
    setRefusedSave(null);
    setSaveFailed(null);
    const found = clientProblems(draft);
    if (found.length > 0) {
      setRefusedForm({ problems: found, draft });
      const inVersion = found.find((problem) => problem.kind === 'version');
      if (found.every((problem) => problem.kind === 'version') && inVersion?.kind === 'version') setActiveLanguage(inVersion.languageCode);
      setFocusRequest((n) => n + 1);
      return;
    }
    setRefusedForm(null);
    const sent = { languages: draft.versions.map((version) => version.languageCode), rowKeys: sentRowKeys(draft.filters) };
    setSaving(true);
    try {
      const saved = await sendConfirmingShadows((accepted) =>
        editing && stored !== null
          ? updateLandingPage(stored.id, updateBody(draft, documents.current, stored.version, accepted))
          : createLandingPage(createBody(draft, documents.current, accepted)),
      );
      if (saved === null) {
        setSaveFailed(t('form.redirectShadows.cancelled'));
        return;
      }
      setChangedDocuments(new Set());
      setBaseline(draft);
      backToList({ filterLandingPageNotice: { kind: 'saved', code: saved.code } });
    } catch (error: unknown) {
      const placed = placeSaveError(error, sent);
      if (placed === null) {
        setSaveFailed(failureMessage(t, 'form.saveFailed', errorCodeOf(error)));
      } else {
        setRefusedSave({ refusal: placed, draft });
        if (placed.place?.kind === 'version') {
          setActiveLanguage(placed.place.languageCode);
          // A refused document opens the area it concerns: one canvas is on screen at a time.
          if (placed.place.field === 'introContent') setActiveSlot('intro');
          if (placed.place.field === 'footerContent') setActiveSlot('footer');
        }
        setFocusRequest((n) => n + 1);
      }
    } finally {
      setSaving(false);
    }
  };

  const reload = async (): Promise<void> => {
    if (dirty) {
      const ok = await confirm({ title: t('form.reload.title'), message: t('form.reload.message'), confirmLabel: t('form.reload.action'), destructive: true });
      if (!ok) return;
    }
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
            <>
              <p>{t('form.delete.addresses')}</p>
              <ul className="space-y-0.5">
                {paths.map((path) => (
                  <li key={path}>
                    <code className="break-all font-mono text-xs">{path}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ),
      confirmLabel: t('form.delete.action'),
      destructive: true,
      action: () => deleteLandingPage(stored.id),
      describeError: (error) => {
        const placed = placeSaveError(error);
        return placed === null ? failureMessage(t, 'form.delete.failed', errorCodeOf(error)) : refusalMessage(t, placed, names, 'form.delete.failed');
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
    const placed = placeSaveError(resource.error);
    return (
      <>
        <PageHeader title={title} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{placed === null ? failureMessage(t, 'form.loadFailed', errorCodeOf(resource.error)) : refusalMessage(t, placed, names, 'form.loadFailed')}</span>
            <Button type="button" variant="outline" size="sm" disabled={resource.refreshing} aria-busy={resource.refreshing || undefined} onClick={() => void resource.refresh()}>
              <RotateCw size={14} aria-hidden="true" />
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  // Read-only values stay legible (`readOnly`, not `disabled`); controls with no read-only state are disabled.
  const readOnly = !canWrite;
  const disabled = !canWrite || saving;
  const fieldForm = canWrite ? formId : undefined;
  const versionConflict = saveRefusal?.code === 'FILTER_LANDING_PAGE_VERSION_CONFLICT';
  const shownVersion = draft.versions.find((version) => version.languageCode === shownLanguage) ?? null;
  const storedVersionOf = (languageCode: string | null) => (languageCode === null ? null : (stored?.languages.find((version) => version.languageCode === languageCode) ?? null));
  const storedVersion = storedVersionOf(shownVersion?.languageCode ?? null);
  const removedStored = shownVersion === null ? storedVersionOf(shownLanguage) : null;
  const checkedPath = (languageCode: string): string | null | undefined => {
    if (shownCheck === null) return undefined;
    return shownCheck.answer.paths.find((entry) => entry.languageCode === languageCode)?.path ?? null;
  };
  const channelUnknown = draft.salesChannelId !== '' && channel === undefined && references.read.channels === 'ready';
  const channelError = joinErrors(pageError('salesChannelId'), !editing && references.read.channels === 'failed' ? t('form.channelsUnread') : undefined);
  const languagesUnread = draft.salesChannelId !== '' && references.read.channels === 'failed';
  const saveMessage = saveRefusal !== null && saveRefusal.place === null ? refusalMessage(t, saveRefusal, names) : saveFailed;
  const canRemove = draft.versions.length > 1;
  const removeHintId = `${formId}-remove-hint`;
  const content: VersionContent =
    !hasEditor ? { kind: 'none' } : zoneProps === null ? { kind: 'readOnly' } : { kind: 'editor', slot: activeSlot, onSlotChange: setActiveSlot, zoneProps, seedKey: String(seedRevision) };

  const otherLanguages =
    languagesWithRefusals.length === 0 && languagesWithWarnings.length === 0 ? null : (
      <ul className="space-y-1 border-t border-border pt-2">
        {languagesWithRefusals.length === 0 ? null : (
          <li className="flex items-start gap-2 text-destructive">
            <AlertCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{t('check.languagesWithRefusals', { languages: languagesWithRefusals.map(languageName).join(', ') })}</span>
          </li>
        )}
        {languagesWithWarnings.length === 0 ? null : (
          <li className="flex items-start gap-2 text-[var(--warn-soft-fg)]">
            <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{t('check.languagesWithWarnings', { languages: languagesWithWarnings.map(languageName).join(', ') })}</span>
          </li>
        )}
      </ul>
    );

  return (
    <>
      <PageHeader
        title={title}
        description={stored?.code}
        titleActions={stored === null ? null : <PageState page={stored} />}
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
      {/*
        The editor is not a <form>: the content zone's canvas renders forms of its own, and a form may
        not hold one. This empty form, outside every canvas, is what the single-line fields and Save
        belong to (`form=`), so Enter in one of them saves; the canvas, the textarea and the pickers
        are not associated with it.
      */}
      {canWrite ? (
        <form
          id={formId}
          hidden
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        />
      ) : null}
      <div ref={formRef} className="space-y-6" {...resource.busyProps}>
        <EditorSection title={t('form.section.page')}>
          <div className="grid gap-4 md:grid-cols-2">
            {editing ? (
              <FormField label={t('form.field.channel')} group error={channelError} hint={t('form.hint.fixed')}>
                <p className="text-sm">{references.channelName(draft.salesChannelId) ?? references.channelFallback(draft.salesChannelId)}</p>
              </FormField>
            ) : (
              <FormField label={t('form.field.channel')} required error={channelError} hint={t('form.hint.fixed')}>
                <Select value={draft.salesChannelId} disabled={disabled} onChange={(event) => void changeChannel(event.target.value)}>
                  <option value="">{t('form.field.channel.placeholder')}</option>
                  {references.channels.map((option) => (
                    <option key={option.id} value={option.id}>
                      {references.channelName(option.id)}
                    </option>
                  ))}
                  {channelUnknown ? <option value={draft.salesChannelId}>{t('list.channelUnknown')}</option> : null}
                </Select>
              </FormField>
            )}
            {editing ? (
              <FormField label={t('form.field.category')} group error={pageError('categoryId')} hint={t('form.hint.fixed')}>
                <p className="text-sm">{references.categoryName(draft.categoryId) ?? references.categoryFallback(draft.categoryId)}</p>
              </FormField>
            ) : (
              <FormField label={t('form.field.category')} required error={pageError('categoryId')} hint={t('form.hint.fixed')}>
                {(control) => (
                  <LandingCategorySelect
                    references={references}
                    id={control.id}
                    value={draft.categoryId}
                    onChange={(categoryId) => setDraft((d) => ({ ...d, categoryId }))}
                    label={t('form.field.category')}
                    placeholder={t('form.field.category.placeholder')}
                    describedBy={control['aria-describedby']}
                    invalid={control['aria-invalid'] === true}
                    required
                    disabled={disabled}
                  />
                )}
              </FormField>
            )}
            <FormField label={t('form.field.code')} required error={pageError('code')} hint={editing ? t('form.hint.code') : t('form.hint.codeProposed')}>
              <Input
                value={draft.code}
                form={fieldForm}
                readOnly={readOnly}
                disabled={saving}
                spellCheck={false}
                maxLength={64}
                className="font-mono"
                onChange={codeKey.onChange}
                onBlur={codeKey.onBlur}
              />
            </FormField>
            <FormField label={t('form.field.position')} error={pageError('position')} hint={t('form.hint.position')}>
              <Input
                value={draft.position}
                form={fieldForm}
                readOnly={readOnly}
                disabled={saving}
                inputMode="numeric"
                onChange={(event) => setDraft((d) => ({ ...d, position: event.target.value }))}
              />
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
            attributesRead={references.read.attributes}
            disabled={disabled}
            canWrite={canWrite}
            onChange={(filters) => setDraft((d) => ({ ...d, filters }))}
            rowError={(rowKey) => messagesAt((place) => place.kind === 'filter' && place.rowKey === rowKey)}
          />
          {/* Mounted empty, so a refusal found while typing is announced, politely. */}
          <p aria-live="polite" className={pageError('filters') === undefined ? 'sr-only' : 'mt-2 flex items-start gap-1 text-sm text-destructive'}>
            {pageError('filters') === undefined ? null : (
              <>
                <AlertCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span>{pageError('filters')}</span>
              </>
            )}
          </p>
        </EditorSection>

        <EditorSection title={t('form.section.versions')}>
          <div className="space-y-4">
            <CheckStatusLine
              phase={checkPhase}
              answer={current?.answer ?? null}
              unfinished={unfinished.map((problem) =>
                problem.kind === 'version' ? `${languageName(problem.languageCode)} – ${t(`form.field.${problem.field}`)}` : t(PAGE_FIELD_LABELS[problem.field]),
              )}
            />
            {languagesUnread ? (
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" role="status">
                <span>{t('version.languagesUnread')}</span>
                <Button type="button" variant="outline" size="sm" onClick={references.rereadChannels}>
                  <RotateCw size={14} aria-hidden="true" />
                  {tc('common.action.retry')}
                </Button>
              </p>
            ) : null}
            {tabLanguages.length === 0 ? (
              languagesUnread ? null : <p className="text-sm text-muted-foreground">{draft.salesChannelId === '' ? t('version.chooseChannel') : t('version.loading')}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 grow basis-64">
                    <ContentLanguageTabs languages={tabLanguages} activeLanguage={shownLanguage} onChange={setActiveLanguage} idBase="filter-landing-page-versions" />
                  </div>
                  {canWrite && shownVersion !== null ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
                      <span id={removeHintId} className="text-xs text-muted-foreground">
                        {canRemove ? t('version.removeHint') : t('version.lastOne')}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive max-sm:min-h-11"
                        disabled={disabled || !canRemove}
                        aria-describedby={removeHintId}
                        onClick={() => removeVersion(shownVersion.languageCode)}
                      >
                        <Trash2 aria-hidden="true" /> {t('version.remove')}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <TabPanel idBase="filter-landing-page-versions" value={shownLanguage ?? ''} tabIndex={-1} className="pt-2">
                  {shownVersion === null ? (
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground">{removedStored === null ? t('version.none') : t('version.removed')}</p>
                      {canWrite && shownLanguage !== null ? (
                        removedStored === null ? (
                          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => addVersion(shownLanguage)}>
                            {t('version.add')}
                          </Button>
                        ) : (
                          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => restoreVersion(shownLanguage)}>
                            <Undo2 aria-hidden="true" /> {t('version.restore')}
                          </Button>
                        )
                      ) : null}
                      {otherLanguages === null ? null : <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">{otherLanguages}</div>}
                    </div>
                  ) : (
                    <VersionPanel
                      key={shownVersion.languageCode}
                      version={shownVersion}
                      isNew={storedVersion === null}
                      storedSlug={storedVersion?.slug ?? null}
                      storedPath={storedVersion !== null && storedVersion.servable ? storedVersion.path : null}
                      storefrontOrigin={channel?.storefrontOrigin ?? null}
                      checkedPath={checkedPath(shownVersion.languageCode)}
                      checkStale={checkStale}
                      products={shownCheck?.answer.matchingProducts?.find((entry) => entry.languageCode === shownVersion.languageCode)}
                      productsUnavailable={shownCheck !== null && shownCheck.answer.matchingProducts === null}
                      warnings={warnings.filter((warning) => warning.languageCode === shownVersion.languageCode)}
                      otherLanguages={otherLanguages}
                      readOnly={readOnly}
                      disabled={saving}
                      canWrite={canWrite}
                      formId={fieldForm}
                      errorOf={versionError(shownVersion.languageCode)}
                      onChange={(next) => setVersion(shownVersion.languageCode, next)}
                      content={content}
                    />
                  )}
                </TabPanel>
              </>
            )}
            {formRefusals.length === 0 ? null : (
              <Alert variant="destructive" live="polite">
                <AlertDescription>
                  <ul className="space-y-1">
                    {formRefusals.map((refusal, index) => (
                      <li key={`${refusal.code}-${index}`}>{refusalMessage(t, refusal, names)}</li>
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
              <Button type="submit" form={formId} disabled={saving} aria-busy={saving || undefined}>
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

/** The stored page's state as the list shows it, where it gets fixed (T038 O6). */
function PageState({ page }: { page: AdminFilterLandingPage }) {
  const t = useTranslation('filter_landing_pages');
  const reasons = page.state === 'inactive' ? [] : [...new Set(page.stateReasons)];
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant={stateTone(page.state)}>{stateLabels.label(t, page.state)}</Badge>
      {reasons.map((reason) => (
        <span key={reason} className="text-xs text-muted-foreground">
          {stateReasonLabels.label(t, reason)}
        </span>
      ))}
    </span>
  );
}

/**
 * The check's progress and outcome, one polite live region mounted before it has text (skill §4):
 * what it waits for, that it runs, that it failed, or what it found — problems and warnings in
 * every language — and the fields a save would still refuse, which the check itself does not judge.
 * The matching products are the version's own panel's to say.
 */
function CheckStatusLine({ phase, answer, unfinished }: { phase: CheckPhase; answer: CheckAnswer | null; unfinished: readonly string[] }) {
  const t = useTranslation('filter_landing_pages');
  const nothingFound = answer !== null && answer.refusals.length === 0 && answer.warnings.length === 0;
  const clean = nothingFound && unfinished.length === 0;
  return (
    <p className="flex min-h-5 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground" role="status">
      {phase === 'idle' ? <span>{t('check.idle')}</span> : null}
      {phase === 'running' ? <span>{t('check.running')}</span> : null}
      {phase === 'failed' ? (
        <>
          <AlertTriangle size={14} aria-hidden="true" className="shrink-0 text-[var(--warn-soft-fg)]" />
          <span>{t('check.failed')}</span>
        </>
      ) : null}
      {phase === 'done' && answer !== null ? (
        <>
          {clean ? <CheckCircle2 size={14} aria-hidden="true" className="shrink-0 text-[var(--success-soft-fg)]" /> : <AlertTriangle size={14} aria-hidden="true" className="shrink-0 text-[var(--warn-soft-fg)]" />}
          <span>
            {clean
              ? t('check.done.clean')
              : nothingFound
                ? t('check.done.addressesClean')
                : t('check.done.issues', { refusals: answer.refusals.length, warnings: answer.warnings.length })}
          </span>
          {unfinished.length === 0 ? null : ' '}
          {unfinished.length === 0 ? null : <span>{t('check.unfinished', { fields: unfinished.join(', ') })}</span>}
        </>
      ) : null}
    </p>
  );
}

/**
 * T073 — the addresses of a `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED`, one line each
 * with what the landing page does to its URL redirects rule there. An address with two rules of the
 * same effect (one per language and one for all) is listed once. As for a category key, an "always"
 * rule gives way on a closed channel or when its target is not public, which the backend cannot see
 * for the target, so that exception is stated once whenever an "always" line is listed.
 */
function RedirectShadowList({ shadows }: { shadows: readonly RedirectShadow[] }): ReactNode {
  const t = useTranslation('filter_landing_pages');
  const lineKey = (shadow: RedirectShadow): string => `${shadow.applies} ${shadow.path}`;
  const lines = [...new Map(shadows.map((shadow) => [lineKey(shadow), shadow])).values()];
  return (
    <div className="space-y-2">
      <p>{t('form.redirectShadows.body')}</p>
      <ul className="list-disc space-y-1 pl-5">
        {lines.map((shadow) => (
          <li key={lineKey(shadow)}>{t(shadow.applies === 'always' ? 'form.redirectShadows.always' : 'form.redirectShadows.if_not_found', { path: shadow.path })}</li>
        ))}
      </ul>
      {lines.some((shadow) => shadow.applies === 'always') && <p>{t('form.redirectShadows.alwaysException')}</p>}
      <p className="text-muted-foreground">{t('form.redirectShadows.hint')}</p>
    </div>
  );
}
