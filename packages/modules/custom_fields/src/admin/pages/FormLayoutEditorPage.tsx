import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { Undo2 } from 'lucide-react';
import {
  ApiError,
  SaveSessionProvider,
  effectiveTextOf,
  isSurfaceVisible,
  useAuth,
  useModulePresence,
  useSaveSession,
  useUnsavedChangesPrompt,
  type SavePart,
} from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ImmediateBadge, SaveSessionActions, SaveSessionSummary, useConfirmDialog, useTranslationLanguageOffer } from '@endora-commerce/admin-kit/components';
import { useAdminContributions, useAdminFormContributions } from '@endora-commerce/admin-kit/zones';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  DetailSkeleton,
  EditorSection,
  InlineStatus,
  PageHeader,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import {
  FormLayoutOverrideInvalidDetailSchema,
  SLOT_OPERATOR_KINDS,
  formLayoutSlotTab,
  isRecordTabZoneName,
  type FormLayoutDetail,
  type FormLayoutSlot,
  type FormLayoutFieldInput,
  type FormLayoutOverrideInvalidDetail,
  type FormLayoutUndoResponse,
} from '@endora-commerce/contracts';
import { formLayoutClient } from '../api/form-layout-client.js';
import { FormLayoutFieldRow, type FieldRowModel } from '../components/FormLayoutFieldRow.js';
import { FormLayoutPreview } from '../components/FormLayoutPreview.js';
import {
  baselineOf,
  changedKeys,
  draftIssues,
  emptyState,
  fieldIssuesOf,
  formKeys,
  layoutSections,
  moveField,
  sameState,
  slotRowsOf,
  stateOf,
  toInput,
  type FieldIssue,
  type LayoutDraft,
  type OperatorState,
} from '../lib/form-layout-draft.js';
import { formName, overrideCodeLabels, undoReasonLabels } from '../lib/form-layout-labels.js';
import { FORMS_PATH } from '../lib/routes.js';

const HOST_MODULE = 'custom_fields';
const FORMS_PERMISSION = 'custom_fields:forms';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; detail: FormLayoutDetail }
  | { kind: 'not-found' }
  | { kind: 'error'; message: string };

/**
 * `/custom-fields/forms/:formId` — one declared form's operator layout
 * (`specs/193-admin-form-extensions/` FR-090 – FR-100, US8,
 * `contracts/operator-form-layout.md` §2, §6).
 *
 * The page reads the form's detail and hands it to the editor under one save
 * session: every change is staged, and the one Save sends the changed keys in
 * one `PUT` — one Command, one operation, one *Undo* (D-300.43). A row the
 * form no longer applies (orphaned, no longer accepted, a switched-off slot
 * module's) cannot be edited and is removed at once through `reset`, which
 * offers its own *Undo*.
 */
export function FormLayoutEditorPage(): ReactNode {
  const t = useTranslation('custom_fields');
  const tc = useTranslation('core');
  const { formId = '' } = useParams<{ formId: string }>();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const sequence = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;

  /** Reads the form; a refresh keeps the editor on screen (no skeleton after the first read). */
  const load = useCallback(
    async (refresh = false): Promise<void> => {
      const current = ++sequence.current;
      if (!refresh) setState({ kind: 'loading' });
      try {
        const detail = await formLayoutClient.get(formId);
        if (current === sequence.current) setState({ kind: 'ready', detail });
      } catch (err) {
        if (current !== sequence.current) return;
        if (err instanceof ApiError && err.status === 404) setState({ kind: 'not-found' });
        else setState({ kind: 'error', message: err instanceof ApiError ? err.envelope.error.message : tRef.current('formLayout.editor.error') });
      }
    },
    [formId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const back = { label: t('formLayout.title'), to: FORMS_PATH };

  if (state.kind === 'loading') {
    return (
      <>
        <PageHeader back={back} title={t('formLayout.editor.titlePending')} />
        <DetailSkeleton tabs={false} rows={6} />
      </>
    );
  }
  if (state.kind === 'not-found' || state.kind === 'error') {
    return (
      <>
        <PageHeader back={back} title={t('formLayout.editor.titlePending')} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span className="break-words">{state.kind === 'error' ? state.message : t('formLayout.editor.notFound')}</span>
            {state.kind === 'error' ? (
              <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={(): void => void load()}>
                {tc('common.action.retry')}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      </>
    );
  }
  return (
    <SaveSessionProvider resetKey={formId} hostModule={HOST_MODULE}>
      <FormLayoutEditor detail={state.detail} reload={(): Promise<void> => load(true)} />
    </SaveSessionProvider>
  );
}

/** What the last write did, for its *Undo* (D-300.43). */
type Operation = { readonly id: string; readonly kind: 'saved' | 'removed' };
type UndoReport = { readonly conflicts: FormLayoutUndoResponse['conflicts']; readonly operationId: string } | null;

function FormLayoutEditor({ detail, reload }: { readonly detail: FormLayoutDetail; readonly reload: () => Promise<void> }): ReactNode {
  const t = useTranslation('custom_fields');
  const { t: translate, language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const canWrite = hasPermission(FORMS_PERMISSION);
  // One read of the enabled languages for every row (issue #2599).
  const languageOffer = useTranslationLanguageOffer([]);
  const session = useSaveSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const status = useInlineStatus();
  const statusRef = useRef<HTMLDivElement>(null);
  const { confirm, confirmDialog } = useConfirmDialog();

  // --- the draft: the operator's unsaved edits over what was read ------------------------
  // Only edits are held, so a new read (a save, a reset, an undo) is the new
  // baseline at once, and an edit still in progress stays over it.
  const baseline = useMemo(() => baselineOf(detail), [detail]);
  const [edits, setEdits] = useState<LayoutDraft>({});
  const draft = useMemo((): LayoutDraft => ({ ...baseline, ...edits }), [baseline, edits]);
  const [issues, setIssues] = useState<readonly FieldIssue[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [operation, setOperation] = useState<Operation | null>(null);
  const [undoReport, setUndoReport] = useState<UndoReport>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  const keys = changedKeys(detail, baseline, draft);
  const hostCount = keys.length;
  useUnsavedChangesPrompt(hostCount + session.dirtyCount > 0);

  const stateOfKey = (key: string): OperatorState => draft[key] ?? emptyState();
  const edit = (key: string, next: OperatorState): void => {
    setEdits((current) => ({ ...current, [key]: next }));
    setIssues((current) => current.filter((issue) => issue.key !== key));
    session.clearOutcome();
    status.clear();
  };
  const toggle = (key: string): void =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // --- slot rows (D-300.17): the contributions this reader would see on this form -------
  const contributions = useAdminFormContributions();
  const contributed = contributions.fields.filter(
    (slot) =>
      slot.fieldSet === detail.fieldSet &&
      (slot.forms === undefined || slot.forms.includes(detail.id)) &&
      isSurfaceVisible(
        { module: slot.module, ...(slot.requiredPermission === undefined ? {} : { requiredPermission: slot.requiredPermission }) },
        { hasPermission, isModulePresent: isPresent },
      ),
  );
  const slotLabels = new Map(contributed.map((slot) => [`${slot.module}.${slot.key}`, translate(slot.module, slot.labelKey)]));
  const slotRows = slotRowsOf(detail, contributed.map((slot) => ({ key: `${slot.module}.${slot.key}` })));
  // `specs/197-universal-record-tabs/` WP-14 (FR-051): a slot anchored to its module's contributed
  // record tab — directly or through its own module's chain — is laid out on that tab, not in a
  // section. Its tab is named by the label the module contributes it under.
  const layoutSlots = contributed.map((slot): FormLayoutSlot => ({ moduleId: slot.module, key: slot.key, anchor: slot.anchor, weight: slot.weight }));
  const tabOfSlot = (key: string): string | null => formLayoutSlotTab(key, layoutSlots);
  const zoneContributions = useAdminContributions();
  const tabLabels = new Map<string, string>();
  for (const entry of zoneContributions) {
    if (entry.tab === undefined || !isRecordTabZoneName(entry.zone) || tabLabels.has(entry.tab.id)) continue;
    // A tab-anchored slot names a tab of its own module (FR-053), so only the module's own label is read.
    if (!entry.tab.id.startsWith(`${entry.module}.`)) continue;
    tabLabels.set(entry.tab.id, translate(entry.module, entry.tab.labelKey));
  }
  const tabLabel = (tab: string): string => tabLabels.get(tab) ?? tab;

  // --- the one Save ----------------------------------------------------------------------
  const issueMessage = (issue: FieldIssue): string => overrideCodeLabels.label(t, issue.code);
  const save = async (): Promise<void> => {
    if (hostCount === 0 && sessionRef.current.dirtyCount === 0) return;
    const states = new Map(keys.map((key) => [key, stateOfKey(key)]));
    const sent: FormLayoutFieldInput[] = keys.map((key) => toInput(detail, key, states.get(key)!));
    const host: SavePart | null =
      hostCount === 0
        ? null
        : {
            id: 'host',
            label: t('formLayout.editor.hostPart'),
            blocking: true,
            count: hostCount,
            // FR-092 before the round trip: the Command's own text checks.
            validate: async () => {
              const found = draftIssues(draft, keys);
              setIssues(found);
              return { fields: Object.fromEntries(found.map((issue) => [`${issue.key}.${issue.kind}`, issueMessage(issue)])) };
            },
            save: async () => {
              try {
                const written = await formLayoutClient.set(detail.id, sent);
                setIssues([]);
                setUndoReport(null);
                setUndoError(null);
                setOperation(written.operationId === null ? null : { id: written.operationId, kind: 'saved' });
                status.show(t('formLayout.undo.saved'));
              } catch (err) {
                if (err instanceof ApiError && err.envelope.error.code === 'FORM_LAYOUT_OVERRIDE_INVALID') {
                  const raw: unknown = err.envelope.error.details;
                  const details = (Array.isArray(raw) ? raw : []).flatMap((entry: unknown): FormLayoutOverrideInvalidDetail[] => {
                    const parsed = FormLayoutOverrideInvalidDetailSchema.safeParse(entry);
                    return parsed.success ? [parsed.data] : [];
                  });
                  setIssues(fieldIssuesOf(sent, details));
                }
                throw err;
              }
              await reload();
              // What was sent is stored now; an edit made while it was on its way stays.
              setEdits((current) =>
                Object.fromEntries(Object.entries(current).filter(([key, state]) => !(states.has(key) && sameState(states.get(key)!, state)))),
              );
            },
          };
    await sessionRef.current.run(host);
  };

  /** The summary's *Show*: the first field with a problem, opened, its first marked control focused. */
  const showPart = (): void => {
    const first = issues[0];
    if (first === undefined) return;
    setExpanded((current) => new Set([...current, first.key]));
    setTimeout(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-form-layout-key]')].find((candidate) => candidate.dataset['formLayoutKey'] === first.key);
      (row?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? row?.querySelector<HTMLElement>('button[aria-expanded]'))?.focus();
    }, 0);
  };

  // --- immediate removals (reset) and undo ----------------------------------------------
  const errorText = (err: unknown, fallback: string): string => (err instanceof ApiError ? err.envelope.error.message : fallback);
  const removeNow = async (resetKeys: readonly string[] | undefined, title: string, message: string, confirmLabel: string): Promise<void> => {
    await confirm({
      title,
      message,
      confirmLabel,
      destructive: true,
      returnFocusTo: () => statusRef.current,
      action: async () => {
        const written = await formLayoutClient.reset(detail.id, resetKeys);
        setUndoReport(null);
        setUndoError(null);
        setOperation(written.operationId === null ? null : { id: written.operationId, kind: 'removed' });
        status.show(t('formLayout.undo.removed'));
        await reload();
      },
      describeError: (err) => errorText(err, t('formLayout.list.error')),
    });
  };

  const undo = async (operationId: string): Promise<void> => {
    setUndoing(true);
    setUndoError(null);
    try {
      const result = await formLayoutClient.undo(operationId);
      if (result.undoStatus === 'partially_reverted') {
        setUndoReport({ conflicts: result.conflicts, operationId });
      } else {
        setUndoReport(null);
        setOperation(null);
        status.show(t('formLayout.undo.done'));
      }
      await reload();
    } catch (err) {
      setUndoError(errorText(err, t('formLayout.undo.failed')));
    } finally {
      setUndoing(false);
      // The Undo the focus was on may be gone: the result is announced, and focus stays near it.
      statusRef.current?.focus();
    }
  };

  // --- the rows --------------------------------------------------------------------------
  const sections = layoutSections(detail, draft);
  const keysOnForm = formKeys(detail);
  const sectionKeys = detail.sections.map((section) => section.key);
  const issuesOf = (key: string): FieldIssue[] => issues.filter((issue) => issue.key === key);
  const hostLabel = (text: FormLayoutDetail['sections'][number]['label']): string | null => {
    const resolved = effectiveTextOf(text, translate, language);
    return resolved === undefined || resolved.length === 0 ? null : resolved;
  };
  const sectionLabels = new Map<string, string>();
  for (const section of detail.sections) {
    const label = hostLabel(section.label);
    if (label !== null) sectionLabels.set(section.key, label);
  }
  const fieldLabels = new Map<string, string>();
  for (const entry of detail.fields) {
    const label = hostLabel(entry.core?.label);
    if (label !== null) fieldLabels.set(entry.key, label);
  }
  const sectionTitle = (key: string): string => {
    const declared = detail.sections.find((section) => section.key === key);
    return hostLabel(declared?.label) ?? t('formLayout.editor.section', { section: key });
  };

  const coreModel = (entry: FormLayoutDetail['fields'][number]): FieldRowModel => {
    const applies = entry.status === 'active' || entry.status === 'owner-absent';
    return {
      key: entry.key,
      entry,
      slot: null,
      label: hostLabel(entry.core?.label),
      status: entry.status,
      showStatus: entry.status !== 'owner-absent' || detail.ownerPresent,
      notices: entry.notices,
      accepts: entry.accepts,
      locks: entry.locks,
      editable: canWrite && applies,
      removable: canWrite && !applies && entry.operator !== null,
    };
  };
  const slotModel = (slot: (typeof slotRows)[number]): FieldRowModel => {
    const applies = slot.status === 'active';
    const module = slot.key.slice(0, slot.key.indexOf('.'));
    // On a tab, its place is the tab: a position names a section or a key of the form (193 FR-128).
    const onTab = tabOfSlot(slot.key) !== null;
    return {
      key: slot.key,
      entry: null,
      label: null,
      slot: { label: slotLabels.get(slot.key) ?? null, module },
      status: slot.status,
      showStatus: true,
      notices: slot.row?.notices ?? [],
      accepts: applies ? SLOT_OPERATOR_KINDS.filter((kind) => !onTab || kind !== 'position') : [],
      locks: [],
      editable: canWrite && applies,
      removable: canWrite && !applies && slot.row !== null,
    };
  };

  const rowFor = (model: FieldRowModel, move?: { isFirst: boolean; isLast: boolean; onMove: (delta: number) => void }): ReactNode => (
    <FormLayoutFieldRow
      key={model.key}
      model={model}
      state={stateOfKey(model.key)}
      stored={baseline[model.key] ?? stateOf(null)}
      issues={issuesOf(model.key)}
      languageOffer={languageOffer}
      expanded={expanded.has(model.key)}
      onToggle={(): void => toggle(model.key)}
      onChange={(next): void => edit(model.key, next)}
      {...(move === undefined ? {} : { move })}
      {...(model.removable
        ? {
            onRemove: (): void =>
              void removeNow([model.key], t('formLayout.remove.title'), t('formLayout.remove.message', { field: model.key }), t('formLayout.remove')),
          }
        : {})}
      sections={sectionKeys}
      sectionLabels={sectionLabels}
      fieldLabels={fieldLabels}
      formKeys={keysOnForm}
    />
  );

  const byKey = new Map(detail.fields.map((entry) => [entry.key, entry]));
  const others = [
    ...detail.fields.filter((entry) => entry.status === 'orphaned' || entry.status === 'no-longer-accepted').map(coreModel),
    ...slotRows.filter((slot) => slot.status !== 'active').map(slotModel),
  ];
  const activeRows = slotRows.filter((slot) => slot.status === 'active');
  const activeSlots = activeRows.filter((slot) => tabOfSlot(slot.key) === null).map(slotModel);
  const tabSlots = new Map<string, FieldRowModel[]>();
  for (const slot of activeRows) {
    const tab = tabOfSlot(slot.key);
    if (tab !== null) tabSlots.set(tab, [...(tabSlots.get(tab) ?? []), slotModel(slot)]);
  }
  const tabGroups = [...tabSlots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // Family members a row names (`attributeValues.color`): listed after the declared keys.
  const declared = new Set(keysOnForm);
  const members = detail.fields.filter((entry) => !declared.has(entry.key) && entry.core !== null && entry.status !== 'orphaned' && entry.status !== 'no-longer-accepted');

  const undoOffered = operation !== null || undoReport !== null;
  const undoTarget = undoReport?.operationId ?? operation?.id ?? null;

  return (
    <>
      <PageHeader
        back={{ label: t('formLayout.title'), to: FORMS_PATH }}
        title={formName(t, detail.id, detail.fieldSet)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div ref={statusRef} tabIndex={-1} className="outline-none">
              {/* Mounted before it has text, so a result is announced (WCAG 4.1.3). */}
              <InlineStatus {...status.props} />
            </div>
            {undoOffered && undoTarget !== null && canWrite && undoReport === null ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 sm:min-h-9"
                aria-busy={undoing}
                disabled={undoing}
                onClick={(): void => void undo(undoTarget)}
              >
                <Undo2 className="size-4" aria-hidden="true" />
                {t('formLayout.undo.action')}
              </Button>
            ) : null}
            {canWrite ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 sm:min-h-9"
                onClick={(): void =>
                  void removeNow(undefined, t('formLayout.editor.resetForm.title'), t('formLayout.editor.resetForm.message'), t('formLayout.editor.resetForm'))
                }
              >
                {t('formLayout.editor.resetForm')}
              </Button>
            ) : null}
          </div>
        }
      />

      <div className="space-y-4">
        <Alert live="off">
          <AlertDescription>{t('formLayout.editor.presentationOnly')}</AlertDescription>
        </Alert>
        {!canWrite ? (
          <Alert live="off">
            <AlertDescription>{t('formLayout.editor.readOnly')}</AlertDescription>
          </Alert>
        ) : null}
        {!detail.ownerPresent ? (
          <Alert variant="warning" live="off">
            <AlertDescription>{t('formLayout.editor.ownerAbsent')}</AlertDescription>
          </Alert>
        ) : null}
        {undoReport !== null ? (
          <Alert variant="warning" live="polite">
            <AlertTitle>{t('formLayout.undo.partial')}</AlertTitle>
            <AlertDescription className="space-y-2">
              <ul className="list-disc pl-5">
                {undoReport.conflicts.map((conflict) => (
                  <li key={conflict.recordId}>
                    {t('formLayout.undo.conflict', { field: conflict.fieldKey, reason: undoReasonLabels.label(t, conflict.reason) })}
                  </li>
                ))}
              </ul>
              {canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 sm:min-h-9"
                  aria-busy={undoing}
                  disabled={undoing}
                  onClick={(): void => void undo(undoReport.operationId)}
                >
                  {t('formLayout.undo.retry')}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {undoError !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{undoError}</AlertDescription>
          </Alert>
        ) : null}
        <SaveSessionSummary outcome={session.lastOutcome} notices={session.notices} onShow={showPart} />

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:items-start">
          <div className="space-y-4">
            <EditorSection title={t('formLayout.editor.fields')} chrome="card">
              {sections.map((section) => (
                <EditorSection key={section.key} as="h3" title={sectionTitle(section.key)}>
                  <div className="divide-y">
                    {section.keys.map((key, index) => {
                      const entry = byKey.get(key);
                      if (entry === undefined) return null;
                      const model = coreModel(entry);
                      const movable = model.editable && entry.accepts.includes('position') && !entry.locks.some((lock) => lock.kind === 'position');
                      return rowFor(
                        model,
                        movable
                          ? {
                              isFirst: index === 0,
                              isLast: index === section.keys.length - 1,
                              onMove: (delta): void => {
                                const next = moveField(detail, draft, key, delta < 0 ? -1 : 1);
                                if (next !== null) edit(key, next[key]!);
                              },
                            }
                          : undefined,
                      );
                    })}
                  </div>
                </EditorSection>
              ))}
              {members.length > 0 ? <div className="divide-y">{members.map((entry) => rowFor(coreModel(entry)))}</div> : null}
            </EditorSection>

            <EditorSection title={t('formLayout.editor.slots.title')} description={t('formLayout.editor.slots.description')} chrome="card">
              {activeSlots.length === 0 && tabGroups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('formLayout.editor.slots.empty')}</p>
              ) : null}
              {activeSlots.length > 0 ? <div className="divide-y">{activeSlots.map((model) => rowFor(model))}</div> : null}
              {tabGroups.map(([tab, models]) => (
                <EditorSection
                  key={`tab:${tab}`}
                  as="h3"
                  title={t('formLayout.editor.slots.onTab', { tab: tabLabel(tab) })}
                  description={t('formLayout.editor.slots.onTab.description')}
                >
                  <div className="divide-y">{models.map((model) => rowFor(model))}</div>
                </EditorSection>
              ))}
            </EditorSection>

            {others.length > 0 ? (
              <EditorSection
                title={t('formLayout.editor.otherRows')}
                description={t('formLayout.editor.otherRows.description')}
                action={canWrite ? <ImmediateBadge /> : null}
                chrome="card"
              >
                <div className="divide-y">{others.map((model) => rowFor(model))}</div>
              </EditorSection>
            ) : null}
          </div>

          <FormLayoutPreview detail={detail} draft={draft} slots={contributed} tabLabel={tabLabel} />
        </div>
      </div>

      <SaveSessionActions hostCount={hostCount} canSave={canWrite} saving={session.saving} onSave={(): void => void save()} />
      {confirmDialog}
    </>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default FormLayoutEditorPage;
