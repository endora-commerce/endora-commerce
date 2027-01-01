import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { RotateCw, Send, Trash2 } from 'lucide-react';
import {
  STAFF_ANNOUNCEMENT_BODY_MAX,
  STAFF_ANNOUNCEMENT_TITLE_MAX,
  type AudienceEntry,
  type StaffAnnouncementAudienceOptions,
  type StaffAnnouncementDetail,
} from '@endora-commerce/contracts';
import { StickyFormActions, useConfirmDialog, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  FormField,
  Input,
  Label,
  PageHeader,
  Switch,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { useFocusFirstInvalid } from '@endora-commerce/admin-kit/lib';
import { staffAnnouncementsApi } from '../api.js';
import { AudiencePicker, type AudienceMode } from '../components/AudiencePicker.js';
import { reachOf } from '../lib/audience.js';
import { errorCodeOf, errorMessage, incompleteFieldsOf } from '../lib/errors.js';
import { formatCount } from '../lib/format.js';

const LIST_PATH = '/staff-announcements';

type Field = 'title' | 'body' | 'audience';

interface Draft {
  title: string;
  body: string;
  mode: AudienceMode | null;
  roleIds: string[];
  requiresAcknowledgement: boolean;
}

function draftOf(detail: StaffAnnouncementDetail): Draft {
  const everyone = detail.audience.some((entry) => entry.kind === 'everyone');
  const roleIds = detail.audience.flatMap((entry) => (entry.kind === 'role' ? [entry.refId] : []));
  return {
    title: detail.title,
    body: detail.body,
    mode: everyone ? 'everyone' : roleIds.length > 0 ? 'roles' : null,
    roleIds,
    requiresAcknowledgement: detail.requiresAcknowledgement,
  };
}

function audienceOf(draft: Draft): AudienceEntry[] {
  if (draft.mode === 'everyone') return [{ kind: 'everyone' }];
  if (draft.mode === 'roles') return draft.roleIds.map((refId) => ({ kind: 'role', refId }));
  return [];
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.requiresAcknowledgement === b.requiresAcknowledgement &&
    JSON.stringify(audienceOf(a)) === JSON.stringify(audienceOf(b))
  );
}

const EMPTY: Draft = { title: '', body: '', mode: null, roleIds: [], requiresAcknowledgement: false };

type FormError = { kind: 'conflict' } | { kind: 'message'; text: string } | null;

export interface StaffAnnouncementEditorPageProps {
  /** The draft to edit; absent on `/staff-announcements/new`. */
  announcement?: StaffAnnouncementDetail;
  /** Hands a changed announcement (published, or reloaded as no longer a draft) back to the route. */
  onChange?: (announcement: StaffAnnouncementDetail) => void;
}

/**
 * Composing an announcement — a new one or a draft
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.2; US1, US4).
 *
 * One save path: *Save draft* creates the announcement, then keeps it with the
 * version it read. *Publish* asks first, naming how many people it reaches now
 * — and warning when that is nobody, which is still allowed — then saves any
 * unsaved change and publishes. The fields a publication needs are checked here
 * before anything is sent; whatever the server still refuses
 * (`STAFF_ANNOUNCEMENT_INCOMPLETE`, a role deleted meanwhile) is mapped onto the
 * fields, and focus moves to the first of them. A stale version offers a reload.
 * *Delete draft* is in the header, away from *Publish*, and asks first.
 */
export function StaffAnnouncementEditorPage(props: StaffAnnouncementEditorPageProps): ReactNode {
  const t = useTranslation('staff_announcements');
  const { tPlural } = useTranslationContext();
  const { language } = useAppLanguage();
  const navigate = useNavigate();
  const ids = { title: useId(), body: useId(), ack: useId(), bodyHint: useId() };

  const [saved, setSaved] = useState<StaffAnnouncementDetail | null>(props.announcement ?? null);
  const [baseline, setBaseline] = useState<Draft>(() => (props.announcement ? draftOf(props.announcement) : EMPTY));
  const [draft, setDraft] = useState<Draft>(baseline);
  const [defaultsLoaded, setDefaultsLoaded] = useState(props.announcement !== undefined);
  const [options, setOptions] = useState<StaffAnnouncementAudienceOptions | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<FormError>(null);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<'save' | 'publish' | 'reload' | null>(null);
  const busy = pending !== null;
  const invalid = useFocusFirstInvalid<HTMLFormElement>();
  const { confirm, confirmDialog } = useConfirmDialog();

  // A new announcement's switch starts at the operator's default (US4 AS-1).
  useEffect(() => {
    if (props.announcement !== undefined) return;
    let live = true;
    staffAnnouncementsApi
      .formDefaults()
      .then((defaults) => {
        if (!live) return;
        setBaseline((previous) => ({ ...previous, requiresAcknowledgement: defaults.requiresAcknowledgement }));
        setDraft((previous) => ({ ...previous, requiresAcknowledgement: defaults.requiresAcknowledgement }));
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setDefaultsLoaded(true);
      });
    return (): void => {
      live = false;
    };
  }, [props.announcement]);

  // Read once; *Publish* waits for it, so the question it asks always has its number.
  const optionsRequest = useRef<Promise<StaffAnnouncementAudienceOptions | null> | null>(null);
  useEffect(() => {
    let live = true;
    optionsRequest.current ??= staffAnnouncementsApi.audienceOptions().catch(() => null);
    void optionsRequest.current.then((answer) => {
      if (!live) return;
      if (answer === null) setOptionsFailed(true);
      else setOptions(answer);
    });
    return (): void => {
      live = false;
    };
  }, []);

  const dirty = useMemo(() => !sameDraft(draft, baseline), [draft, baseline]);

  const edit = (patch: Partial<Draft>, field?: Field): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setNotice('');
    if (field) setFieldErrors((previous) => ({ ...previous, [field]: undefined }));
  };

  const adopt = useCallback((detail: StaffAnnouncementDetail): void => {
    const next = draftOf(detail);
    setSaved(detail);
    setBaseline(next);
    setDraft(next);
  }, []);

  const fail = (error: unknown, fallbackKey: string): void => {
    if (errorCodeOf(error) === 'STAFF_ANNOUNCEMENT_VERSION_CONFLICT') {
      setFormError({ kind: 'conflict' });
      return;
    }
    const fields = incompleteFieldsOf(error);
    if (fields !== null) {
      const messages: Partial<Record<Field, string>> = {};
      if (fields.title) messages.title = t('editor.error.required.title');
      if (fields.body) messages.body = t('editor.error.required.body');
      if (fields.audience) {
        messages.audience = fields.audience === 'role_missing' ? t('editor.error.roleMissing') : audienceRequired();
      }
      setFieldErrors(messages);
      setFormError({ kind: 'message', text: t('editor.error.incomplete') });
      invalid.refuse();
      return;
    }
    setFormError({ kind: 'message', text: errorMessage(error, t, fallbackKey) });
  };

  /** Creates or updates; answers the saved announcement, or `null` after a refusal it has shown. */
  const save = async (): Promise<StaffAnnouncementDetail | null> => {
    const body = {
      title: draft.title,
      body: draft.body,
      audience: audienceOf(draft),
      requiresAcknowledgement: draft.requiresAcknowledgement,
    };
    try {
      const detail = saved
        ? await staffAnnouncementsApi.update(saved.id, { expectedVersion: saved.version, ...body })
        : await staffAnnouncementsApi.create(body);
      adopt(detail);
      return detail;
    } catch (error) {
      fail(error, 'editor.error.save');
      return null;
    }
  };

  const saveDraft = async (event?: Pick<FormEvent, 'preventDefault'>): Promise<boolean> => {
    event?.preventDefault();
    setPending('save');
    setFormError(null);
    setNotice('');
    const detail = await save();
    setPending(null);
    if (detail === null) return false;
    if (!saved) {
      void navigate(`${LIST_PATH}/${detail.id}`, { replace: true });
    } else {
      setNotice(t('editor.saved'));
    }
    return true;
  };

  const audienceRequired = (): string =>
    t(draft.mode === 'roles' ? 'editor.error.required.roles' : 'editor.error.required.audience');

  const missingFields = (): Partial<Record<Field, string>> => {
    const missing: Partial<Record<Field, string>> = {};
    if (draft.title.trim() === '') missing.title = t('editor.error.required.title');
    if (draft.body.trim() === '') missing.body = t('editor.error.required.body');
    if (audienceOf(draft).length === 0) missing.audience = audienceRequired();
    return missing;
  };

  const publish = async (): Promise<void> => {
    setFormError(null);
    setNotice('');
    const missing = missingFields();
    if (Object.keys(missing).length > 0) {
      setFieldErrors(missing);
      invalid.refuse();
      return;
    }
    const reach = reachOf(audienceOf(draft), options ?? (await optionsRequest.current) ?? null);
    const yes = await confirm({
      title: t('editor.publishConfirm.title'),
      message:
        reach === 0
          ? t('editor.publishConfirm.nobody')
          : reach === null
            ? t('editor.publishConfirm.unknown')
            : tPlural('staff_announcements', 'editor.publishConfirm.body', reach, { count: formatCount(reach, language) }),
      confirmLabel: t('editor.publishConfirm.confirm'),
    });
    if (!yes) return;
    setPending('publish');
    let current = saved;
    if (current === null || dirty) current = await save();
    if (current === null) {
      setPending(null);
      return;
    }
    try {
      const published = await staffAnnouncementsApi.publish(current.id, current.version);
      setBaseline(draftOf(published));
      setPending(null);
      if (props.onChange) props.onChange(published);
      else void navigate(`${LIST_PATH}/${published.id}`, { replace: true });
    } catch (error) {
      setPending(null);
      fail(error, 'editor.error.save');
    }
  };

  const reload = async (): Promise<void> => {
    if (!saved) return;
    setPending('reload');
    try {
      const fresh = await staffAnnouncementsApi.get(saved.id);
      setFormError(null);
      setFieldErrors({});
      if (fresh.status !== 'draft' && props.onChange) {
        props.onChange(fresh);
        return;
      }
      adopt(fresh);
    } catch (error) {
      setFormError({ kind: 'message', text: errorMessage(error, t, 'editor.error.load') });
    } finally {
      setPending(null);
    }
  };

  const remove = async (): Promise<void> => {
    if (!saved) return;
    const target = saved;
    const yes = await confirm({
      title: t('editor.deleteConfirm.title'),
      message: t('editor.deleteConfirm.body'),
      confirmLabel: t('editor.deleteConfirm.confirm'),
      destructive: true,
      action: () => staffAnnouncementsApi.remove(target.id, target.version),
      describeError: (error) => errorMessage(error, t, 'editor.error.save'),
    });
    if (!yes) return;
    setBaseline(draft);
    void navigate(LIST_PATH);
  };

  const guard = useUnsavedChangesGuard({ dirty: dirty && pending === null, onSave: () => saveDraft() });

  const counter = (count: number, max: number): ReactNode => {
    const values = { count: formatCount(count, language), max: formatCount(max, language) };
    return (
      <span className="text-xs tabular-nums text-muted-foreground">
        <span aria-hidden="true">{t('field.counter', values)}</span>
        <span className="sr-only">{t('field.counter.label', values)}</span>
      </span>
    );
  };

  return (
    <>
      <PageHeader
        title={saved ? t('editor.edit.title') : t('editor.new.title')}
        back={{ label: t('nav.manage.label'), to: LIST_PATH }}
        actions={
          saved ? (
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 text-destructive hover:text-destructive sm:min-h-9"
              disabled={busy}
              onClick={(): void => void remove()}
            >
              <Trash2 aria-hidden="true" />
              {t('editor.delete')}
            </Button>
          ) : null
        }
      />
      <Card className="max-w-3xl">
        <CardContent>
          <form ref={invalid.containerRef} className="space-y-6" noValidate onSubmit={(event): void => void saveDraft(event)}>
            {formError?.kind === 'conflict' ? (
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>{t('editor.error.conflict')}</span>
                  <Button type="button" variant="outline" size="sm" disabled={pending === 'reload'} onClick={(): void => void reload()}>
                    <RotateCw size={14} aria-hidden="true" />
                    {t('editor.reload')}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            <FormField
              label={t('field.title')}
              required
              error={fieldErrors.title}
              action={counter(draft.title.length, STAFF_ANNOUNCEMENT_TITLE_MAX)}
            >
              <Input
                id={ids.title}
                value={draft.title}
                maxLength={STAFF_ANNOUNCEMENT_TITLE_MAX}
                disabled={busy}
                onChange={(event): void => edit({ title: event.target.value }, 'title')}
              />
            </FormField>

            <FormField
              label={t('field.body')}
              required
              hint={t('field.body.hint')}
              error={fieldErrors.body}
              action={counter(draft.body.length, STAFF_ANNOUNCEMENT_BODY_MAX)}
            >
              <Textarea
                id={ids.body}
                value={draft.body}
                rows={10}
                maxLength={STAFF_ANNOUNCEMENT_BODY_MAX}
                disabled={busy}
                onChange={(event): void => edit({ body: event.target.value }, 'body')}
              />
            </FormField>

            <AudiencePicker
              mode={draft.mode}
              roleIds={draft.roleIds}
              options={options}
              optionsFailed={optionsFailed}
              error={fieldErrors.audience}
              disabled={busy}
              onModeChange={(mode): void => edit({ mode }, 'audience')}
              onRoleIdsChange={(roleIds): void => edit({ roleIds }, 'audience')}
            />

            <div className="space-y-1">
              <div className="flex min-h-11 items-center gap-2 sm:min-h-9">
                <Switch
                  id={ids.ack}
                  checked={draft.requiresAcknowledgement}
                  busy={!defaultsLoaded}
                  disabled={busy || !defaultsLoaded}
                  aria-describedby={`${ids.ack}-hint`}
                  onCheckedChange={(on): void => edit({ requiresAcknowledgement: on })}
                />
                <Label htmlFor={ids.ack}>{t('field.acknowledgement')}</Label>
              </div>
              <p id={`${ids.ack}-hint`} className="text-xs text-muted-foreground">
                {t('field.acknowledgement.hint')}
              </p>
            </div>

            <StickyFormActions
              desktop="sticky"
              dirty={dirty}
              error={formError?.kind === 'message' ? formError.text : null}
              status={
                <span role="status" className="text-sm text-muted-foreground">
                  {notice}
                </span>
              }
              secondary={
                <Button type="submit" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} aria-busy={pending === 'save'}>
                  {pending === 'save' ? t('editor.saving') : t('editor.saveDraft')}
                </Button>
              }
              primary={
                <Button
                  type="button"
                  className="min-h-11 sm:min-h-9"
                  disabled={busy}
                  aria-busy={pending === 'publish'}
                  onClick={(): void => void publish()}
                >
                  <Send aria-hidden="true" />
                  {pending === 'publish' ? t('editor.publishing') : t('editor.publish')}
                </Button>
              }
            />
          </form>
        </CardContent>
      </Card>
      {confirmDialog}
      {guard.dialog}
    </>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StaffAnnouncementEditorPage;
