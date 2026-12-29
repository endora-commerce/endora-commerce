import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { CustomFieldDefinitionDto, RecordReference, SupportedEntityType } from '@endora-commerce/contracts';
// `apiClient` through the kit's `lib` barrel — see `CustomFieldValuesPanel.tsx`.
import { apiClient, formatDateTime, useAuth } from '../../lib/index.js';
import { Alert, AlertDescription } from '../../ui/alert.js';
import { Badge } from '../../ui/badge.js';
import { Button } from '../../ui/button.js';
import { Label } from '../../ui/label.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { EditorSection, useEditorSectionChrome, type EditorSectionChrome } from '../../ui/editor-section.js';
import { ModalDialog } from '../modal-dialog/ModalDialog.js';
import { resolveCustomFieldLabel } from '../custom-field-filters/custom-field-filter-chips.js';
import { CustomFieldValuesPanel, formatReadValue } from '../custom-field-values/CustomFieldValuesPanel.js';
import { customFieldErrorsOf } from '../custom-field-values/custom-field-errors.js';
import { ReferenceField } from '../references/ReferenceField.js';
import { ReferenceText } from '../references/ReferenceText.js';
import type { ReferenceLookups, ReferenceTriggerKind } from '../references/reference-kinds.js';
import { COMMENT_MAX_LENGTH, CommentComposer, commentErrorMessage } from './CommentComposer.js';

/** A note or a message of a record — CRM's `OpportunityComment` and Projects' `ProjectComment` alike. */
export interface RecordComment {
  id: string;
  kind: 'note' | 'message';
  author: { id: string; name: string };
  body: string;
  references: RecordReference[];
  editedAt: string | null;
  /**
   * When the entry was deleted — set only by a record that keeps a deleted
   * entry in its thread (a Task's comment, `specs/165-task-management/` R-6).
   */
  deletedAt?: string | null;
  createdAt: string;
  /** A note's custom-field values (issue #2005), keyed by definition key; absent on a record whose notes take none. */
  customFieldValues?: Record<string, unknown>;
}

/** The record's own requests for its notes or messages. Keep it stable between renders: a new one reads again. */
export interface CommentThreadApi<C extends RecordComment = RecordComment> {
  list: () => Promise<C[]>;
  /**
   * `customFieldValues` is sent for a note when the thread has a {@link
   * CommentThreadProps.customFieldEntityType} and the writer chose a value (issue #2005); absent
   * otherwise — the server reads that as `{}` and enforces a required field either way.
   */
  add: (body: string, customFieldValues?: Record<string, unknown>) => Promise<C>;
  /** `customFieldValues` holds only the keys the writer changed, absent when none — the server merges. */
  update: (commentId: string, body: string, customFieldValues?: Record<string, unknown>) => Promise<C>;
  remove: (commentId: string) => Promise<void>;
}

/** The sentences one tab says; the thread itself knows no wording of its own kind. */
export interface CommentThreadCopy {
  /** Names the list for assistive technology. */
  title: string;
  empty: string;
  /**
   * One line above the thread — who may read it, a rule the entries do not show. Keep it to one
   * clause, and omit it when there is none: nothing is drawn then (issue #1503, UX audit SHELL-22 —
   * hints are off unless the tab has something to say).
   */
  hint?: string;
  composerLabel: string;
  /**
   * One line under the composer, describing the field — a rule about what is
   * about to be sent ("Cannot be edited after sending."). Omit it when there is
   * none; nothing is drawn then.
   */
  composerHint?: string;
  composerPlaceholder: string;
  composerSubmit: string;
  /** Spoken once an entry was added. */
  added: string;
  /** The body of the question before a note is deleted — what the record's history keeps of it. */
  deleteBody: string;
}

export interface CommentThreadProps<C extends RecordComment = RecordComment> {
  kind: 'note' | 'message';
  api: CommentThreadApi<C>;
  /** Whether the reader may write here — the record's own write permission. */
  canWrite: boolean;
  copy: CommentThreadCopy;
  /** What a text may refer to — the trigger table of {@link ReferenceField}. */
  referenceKinds: readonly ReferenceTriggerKind[];
  /** Where the references' suggestions come from. */
  lookups: ReferenceLookups;
  /**
   * An entry was added or deleted — there is one more, or one fewer, than
   * before. Whoever shows a count of them reads it again. Not called for an
   * edit, which changes no number.
   */
  onCountChange?: () => void | Promise<void>;
  /**
   * The entries on screen, each time they are read or change — for whoever
   * keeps something about them, as the Messages tab keeps what was read.
   */
  onEntries?: (entries: readonly C[]) => void;
  /** A referenced Order's status by name; without it, its code. */
  orderStatusLabel?: (code: string) => string;
  /**
   * A deleted entry keeps its place, marked as deleted and with nothing left
   * to change (a Task's comments, `specs/165-task-management/` R-6). Without
   * it a deleted entry leaves the list, as a CRM or Project note does.
   */
  keepDeleted?: boolean;
  /** An entry's time in words; `formatDateTime` when the record has no format of its own. */
  formatTime?: (iso: string) => string;
  /**
   * Issue #1437 (DS-03) — `section` by default: the thread sits under the host's own heading or
   * tab, with no frame and no heading of its own. `card` draws a card titled `copy.title` around
   * it, for a thread standing alone on a page.
   */
  chrome?: EditorSectionChrome;
  /**
   * Issue #2005 — the custom-field entity type of this record's **notes** (`opportunity_note`,
   * `project_note`). Given, a note thread offers the type's fields in its composer and in a note's
   * edit form, with `CustomFieldValuesPanel`'s inputs, and shows a line of each note's values. A
   * message thread ignores it: a message takes no fields.
   */
  customFieldEntityType?: SupportedEntityType;
}

/** Whether a stored value is something to show — not absent, empty or an empty choice. */
function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0);
}

/** The refusals still true once the values went from `before` to `after`: a changed field's goes. */
function refusalsLeft(
  refusals: Record<string, string>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(refusals).filter(([key]) => Object.is(before[key], after[key])));
}

/**
 * The notes, or the messages, of one record (CRM's `contracts/admin-api.md`
 * §6, promoted by `specs/163-projects-and-tasks/` research R-17): the entries
 * oldest first and, for a reader who may write, the composer under them.
 *
 * **What may be changed is decided twice, and the server's answer wins.** A
 * note shows *Edit* and *Delete* only to the administrator who wrote it —
 * authorship is not a permission, so the platform administrator sees none on a
 * colleague's note. A message shows neither to anybody: it cannot be changed
 * once sent. Both rules are the server's; the screen only refrains from
 * offering what would be refused, and shows the refusal if one comes anyway.
 */
export function CommentThread<C extends RecordComment = RecordComment>(props: CommentThreadProps<C>): ReactNode {
  const { api, kind, copy, canWrite, onCountChange, onEntries } = props;
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const inherited = useEditorSectionChrome();
  const chrome = props.chrome ?? inherited;
  const { me } = useAuth();
  const myId = me?.adminUser.id ?? null;
  const editFieldId = useId();

  const [entries, setEntries] = useState<C[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<C | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const sequence = useRef(0);
  const fieldsPrefix = useId();

  // Issue #2005 — a note's custom fields: the definitions, read once for the composer, the edit
  // form and the value lines; the composer's values and refusals; the edit form's.
  const fieldsType = kind === 'note' ? props.customFieldEntityType : undefined;
  const [definitions, setDefinitions] = useState<CustomFieldDefinitionDto[] | null>(null);
  const [definitionsFailed, setDefinitionsFailed] = useState(false);
  const [definitionsLoading, setDefinitionsLoading] = useState(fieldsType !== undefined);
  const [definitionsRead, setDefinitionsRead] = useState(0);
  const [composerValues, setComposerValues] = useState<Record<string, unknown>>({});
  const [composerErrors, setComposerErrors] = useState<Record<string, string>>({});
  // A new composer panel after each note, so the next one starts with no values.
  const [composerRound, setComposerRound] = useState(0);
  const [editValues, setEditValues] = useState<Record<string, unknown>>({});
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (fieldsType === undefined) return undefined;
    let live = true;
    setDefinitionsLoading(true);
    apiClient
      .get<{ data: CustomFieldDefinitionDto[] }>(`/api/v1/admin/custom-fields/definitions?entityType=${fieldsType}`)
      .then(
        (response) => {
          if (!live) return;
          setDefinitions(response.data);
          setDefinitionsFailed(false);
        },
        () => {
          if (live) setDefinitionsFailed(true);
        },
      )
      .finally(() => {
        if (live) setDefinitionsLoading(false);
      });
    return (): void => {
      live = false;
    };
  }, [fieldsType, definitionsRead]);
  // While the fields load a note waits: a required one would be refused before its writer saw it.
  // Once the read has failed the note can be sent — the server still enforces a required field.
  const fieldsPending = fieldsType !== undefined && definitions === null && definitionsLoading;

  const load = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const found = await api.list();
      if (current === sequence.current) setEntries(found);
    } catch (failure) {
      if (current === sequence.current) setError(commentErrorMessage(failure, t('comments.error.load')));
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (entries !== null) onEntries?.(entries);
  }, [entries, onEntries]);

  const add = async (body: string): Promise<void> => {
    let created: C;
    try {
      // Only a bag with something in it: the server reads an absent bag as `{}` and enforces a
      // required field either way, so a note with no field sends what it always sent.
      const values = fieldsType !== undefined && Object.keys(composerValues).length > 0 ? composerValues : undefined;
      created = values === undefined ? await api.add(body) : await api.add(body, values);
    } catch (failure) {
      // A refused value is shown at its field; the composer shows the sentence and keeps the text.
      setComposerErrors(customFieldErrorsOf(failure) ?? {});
      throw failure;
    }
    setComposerValues({});
    setComposerErrors({});
    setComposerRound((round) => round + 1);
    setEntries((previous) => [...(previous ?? []), created]);
    setNotice(copy.added);
    void onCountChange?.();
  };

  const saveEdit = async (): Promise<void> => {
    if (editingId === null) return;
    const body = draft.trim();
    if (body === '') {
      setEditError(t('comments.error.empty'));
      return;
    }
    setSaving(true);
    setEditError(null);
    setEditErrors({});
    try {
      const changed = fieldsType !== undefined && Object.keys(editValues).length > 0 ? editValues : undefined;
      const updated = changed === undefined ? await api.update(editingId, body) : await api.update(editingId, body, changed);
      setEntries((previous) =>
        (previous ?? []).map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingId(null);
      setNotice(t('comments.updated'));
    } catch (failure) {
      setEditError(commentErrorMessage(failure, t('comments.error.save')));
      setEditErrors(customFieldErrorsOf(failure) ?? {});
    } finally {
      setSaving(false);
    }
  };

  const changeComposerValues = (next: Record<string, unknown>): void => {
    setComposerErrors((refusals) => refusalsLeft(refusals, composerValues, next));
    setComposerValues(next);
  };

  const changeEditValues = (next: Record<string, unknown>): void => {
    setEditErrors((refusals) => refusalsLeft(refusals, editValues, next));
    setEditValues(next);
  };

  /** The custom fields of a note, as `CustomFieldValuesPanel` draws them — embedded, no button of its own. */
  const fieldsPanel = (
    idPrefix: string,
    values: Record<string, unknown>,
    onChange: (values: Record<string, unknown>) => void,
    fieldErrors: Record<string, string>,
  ): ReactNode =>
    fieldsType === undefined ? null : definitions === null && definitionsFailed ? (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{t('customFields.loadFailed')}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            disabled={definitionsLoading}
            aria-busy={definitionsLoading}
            onClick={(): void => setDefinitionsRead((read) => read + 1)}
          >
            {t('common.action.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    ) : definitions === null ? (
      <p role="status" className="text-xs text-muted-foreground">
        {t('customFields.loading')}
      </p>
    ) : (
      <CustomFieldValuesPanel
        entityType={fieldsType}
        definitions={definitions}
        fieldIdPrefix={idPrefix}
        values={values}
        onChange={onChange}
        fieldErrors={fieldErrors}
        language={language}
        chrome="section"
        titleAs="h3"
      />
    );

  /** One line of a note's stored values, by label — the fields a reader is shown at all. */
  const valueLine = (item: C): ReactNode => {
    if (fieldsType === undefined || definitions === null || item.kind !== 'note') return null;
    const stored = item.customFieldValues ?? {};
    const shown = definitions.filter((d) => (d.adminAccess ?? 'edit') !== 'hidden' && hasValue(stored[d.key]));
    if (shown.length === 0) return null;
    return (
      <dl aria-label={t('customFields.title')} className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {shown.map((d) => (
          <div key={d.id} className="flex gap-1">
            <dt className="text-muted-foreground">{resolveCustomFieldLabel(d.label, d.labelDefault, language)}:</dt>
            <dd className="text-foreground">{formatReadValue(d, stored[d.key], language, t)}</dd>
          </div>
        ))}
      </dl>
    );
  };

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.remove(pendingDelete.id);
      const deletedAt = new Date().toISOString();
      setEntries((previous) =>
        props.keepDeleted
          ? (previous ?? []).map((item) =>
              item.id === pendingDelete.id ? { ...item, body: '', references: [], deletedAt } : item,
            )
          : (previous ?? []).filter((item) => item.id !== pendingDelete.id),
      );
      setPendingDelete(null);
      setNotice(t('comments.deleted'));
      void onCountChange?.();
    } catch (failure) {
      setDeleteError(commentErrorMessage(failure, t('comments.error.delete')));
    } finally {
      setDeleting(false);
    }
  };

  const thread = (
    <div className="space-y-5">
      {copy.hint ? <p className="text-sm text-muted-foreground">{copy.hint}</p> : null}

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void load()}>
              {t('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {entries === null ? (
        loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('common.state.loading')}
          </p>
        ) : null
      ) : entries.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">{copy.empty}</p>
      ) : (
        // One rule between entries, not a box around each: a frame inside the host's card is a
        // defect unless it is a field (issue #1437).
        <ol aria-label={copy.title} className="divide-y divide-border">
          {entries.map((item) => {
            const deleted = Boolean(item.deletedAt);
            // Only a note, only its author, only with the right to write at all — and never once deleted.
            const mine = !deleted && canWrite && kind === 'note' && myId !== null && item.author.id === myId;
            const editing = editingId === item.id;
            return (
              <li key={item.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="text-sm font-medium text-foreground">{item.author.name}</span>
                    <time dateTime={item.createdAt}>{props.formatTime ? props.formatTime(item.createdAt) : formatDateTime(item.createdAt, language)}</time>
                    {item.editedAt && !deleted ? (
                      <Badge variant="outline" className="font-normal">
                        {t('comments.edited')}
                      </Badge>
                    ) : null}
                  </p>
                  {mine && !editing ? (
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 sm:min-h-9"
                        onClick={(): void => {
                          setEditingId(item.id);
                          setDraft(item.body);
                          setEditValues({});
                          setEditErrors({});
                          setEditError(null);
                          setNotice('');
                        }}
                      >
                        <Pencil aria-hidden="true" className="size-4" />
                        {t('comments.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 sm:min-h-9"
                        onClick={(): void => {
                          setDeleteError(null);
                          setPendingDelete(item);
                          setNotice('');
                        }}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                        {t('comments.delete')}
                      </Button>
                    </div>
                  ) : null}
                </div>
                {deleted ? (
                  <p className="mt-2 text-sm italic text-muted-foreground">{t('comments.removedEntry')}</p>
                ) : editing ? (
                  <div className="mt-2 space-y-2">
                    <Label htmlFor={`${editFieldId}-${item.id}`}>{t('comments.edit.label')}</Label>
                    <ReferenceField
                      id={`${editFieldId}-${item.id}`}
                      kinds={props.referenceKinds}
                      lookups={props.lookups}
                      references={item.references}
                      rows={4}
                      value={draft}
                      maxLength={COMMENT_MAX_LENGTH}
                      disabled={saving}
                      autoFocus
                      aria-invalid={editError !== null}
                      onValueChange={setDraft}
                    />
                    {fieldsPanel(`${fieldsPrefix}-edit-${item.id}`, item.customFieldValues ?? {}, changeEditValues, editErrors)}
                    {editError ? (
                      <p role="alert" className="text-xs text-destructive">
                        {editError}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11 sm:min-h-9"
                        disabled={saving}
                        onClick={(): void => setEditingId(null)}
                      >
                        {t('common.action.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        className="min-h-11 sm:min-h-9"
                        disabled={saving || fieldsPending}
                        aria-busy={saving}
                        onClick={(): void => void saveEdit()}
                      >
                        {t('common.action.save')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mt-2 text-sm">
                      <ReferenceText
                        text={item.body}
                        references={item.references}
                        {...(props.orderStatusLabel ? { orderStatusLabel: props.orderStatusLabel } : {})}
                      />
                    </div>
                    {valueLine(item)}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {/* Mounted before it has text, so the announcement is reliable. */}
      <p role="status" className="text-sm text-muted-foreground">
        {notice}
      </p>

      {canWrite ? (
        <CommentComposer
          label={copy.composerLabel}
          placeholder={copy.composerPlaceholder}
          submitLabel={copy.composerSubmit}
          {...(copy.composerHint ? { hint: copy.composerHint } : {})}
          referenceKinds={props.referenceKinds}
          lookups={props.lookups}
          onSubmit={add}
          notReady={fieldsPending}
        >
          <Fragment key={composerRound}>
            {fieldsPanel(`${fieldsPrefix}-new`, {}, changeComposerValues, composerErrors)}
          </Fragment>
        </CommentComposer>
      ) : null}

      {pendingDelete ? (
        <ModalDialog
          title={t('comments.delete.title')}
          busy={deleting}
          onClose={(): void => setPendingDelete(null)}
          footer={
            <>
              <Button
                variant="outline"
                className="min-h-11 sm:min-h-9"
                disabled={deleting}
                onClick={(): void => setPendingDelete(null)}
              >
                {t('common.action.cancel')}
              </Button>
              <Button
                variant="destructive"
                className="min-h-11 sm:min-h-9"
                disabled={deleting}
                aria-busy={deleting}
                onClick={(): void => void confirmDelete()}
              >
                {t('comments.delete.confirm')}
              </Button>
            </>
          }
        >
          <p className="text-sm">{copy.deleteBody}</p>
          {deleteError ? (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          ) : null}
        </ModalDialog>
      ) : null}
    </div>
  );

  // The host's heading or tab names a section; a card standing alone names itself.
  return chrome === 'card' ? (
    <EditorSection chrome="card" title={copy.title}>
      {thread}
    </EditorSection>
  ) : (
    thread
  );
}
