import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { RotateCw, Trash2 } from 'lucide-react';
import type { UrlRedirectCreateBody, UrlRedirectRule, UrlRedirectValidateResponse } from '@endora-commerce/contracts';
import { ApiError, useAuth, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  DetailSkeleton,
  EditorSection,
  FormField,
  Input,
  PageHeader,
  Select,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import {
  StickyFormActions,
  contentLanguageName,
  useBreadcrumbTrail,
  useChannelLanguages,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { EntityTargetPicker } from '../components/EntityTargetPicker.js';
import { IssueList, RefusalItem, issueOfError, refusalMessage } from '../components/IssueList.js';
import { createRule, deleteRule, getRule, listChannelStatus, updateRule, validateRule } from '../lib/api.js';
import {
  appliesHints,
  appliesLabels,
  entityTypeLabels,
  matchTypeHints,
  matchTypeLabels,
  queryHandlingHints,
  queryHandlingLabels,
  statusCodeHints,
  statusCodeLabels,
  targetKindLabels,
  type StatusCodeValue,
} from '../lib/labels.js';

/**
 * The rule form (`specs/213-url-redirects/` T068, US1, US5), for a new rule at `/url-redirects/new`
 * and a stored one at `/url-redirects/:id`.
 *
 * Every change is checked live: after a short pause the draft goes to `POST /rules/validate`, which
 * writes nothing and answers every refusal and warning the save would meet (`contracts/admin-api.md`
 * §1, §5). The two refusals the operator may lift — hiding a live page and flattening a chain —
 * offer their confirmation beside the check, and the confirmation travels with the next check and
 * with the save. The save is one request; the server stays the authority.
 */

type TargetKind = 'path' | 'url' | 'entity';

interface Draft {
  readonly salesChannelId: string;
  readonly languageCode: string;
  readonly matchType: UrlRedirectRule['matchType'];
  readonly source: string;
  readonly queryHandling: UrlRedirectRule['queryHandling'];
  readonly applies: UrlRedirectRule['applies'];
  readonly statusCode: StatusCodeValue;
  readonly targetKind: TargetKind;
  readonly targetPath: string;
  readonly keepRemainder: boolean;
  readonly targetUrl: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly enabled: boolean;
  readonly note: string;
}

const EMPTY_DRAFT: Draft = {
  salesChannelId: '',
  languageCode: '',
  matchType: 'exact',
  source: '',
  queryHandling: 'ignore',
  applies: 'always',
  // FR-004: a new rule is a permanent redirect unless the operator says otherwise.
  statusCode: '301',
  targetKind: 'path',
  targetPath: '',
  keepRemainder: false,
  targetUrl: '',
  entityType: 'product',
  entityId: null,
  enabled: true,
  note: '',
};

const STATUS_CODES: readonly StatusCodeValue[] = ['301', '302', '307', '308', '410'];
const TARGET_KINDS: readonly TargetKind[] = ['path', 'url', 'entity'];

function draftOf(rule: UrlRedirectRule): Draft {
  const target = rule.target;
  return {
    salesChannelId: rule.salesChannelId ?? '',
    languageCode: rule.languageCode ?? '',
    matchType: rule.matchType,
    source: rule.source,
    queryHandling: rule.queryHandling,
    applies: rule.applies,
    statusCode: String(rule.statusCode) as StatusCodeValue,
    targetKind: target.kind === 'none' ? 'path' : target.kind,
    targetPath: target.kind === 'path' ? target.path : '',
    keepRemainder: target.kind === 'path' && target.keepRemainder === true,
    targetUrl: target.kind === 'url' ? target.url : '',
    entityType: target.kind === 'entity' ? target.entityType : 'product',
    entityId: target.kind === 'entity' ? target.entityId : null,
    enabled: rule.enabled,
    note: rule.note ?? '',
  };
}

/** The rule fields of a create, update or validate body. */
function ruleBody(draft: Draft): Omit<UrlRedirectCreateBody, 'confirmShadowing' | 'flattenChains' | 'notFoundEntryId'> {
  const target: UrlRedirectCreateBody['target'] =
    draft.statusCode === '410'
      ? { kind: 'none' }
      : draft.targetKind === 'url'
        ? { kind: 'url', url: draft.targetUrl.trim() }
        : draft.targetKind === 'entity'
          ? { kind: 'entity', entityType: draft.entityType, entityId: draft.entityId ?? '' }
          : { kind: 'path', path: draft.targetPath.trim(), ...(draft.matchType === 'prefix' && draft.keepRemainder ? { keepRemainder: true } : {}) };
  return {
    salesChannelId: draft.salesChannelId === '' ? null : draft.salesChannelId,
    languageCode: draft.languageCode === '' ? null : draft.languageCode,
    matchType: draft.matchType,
    source: draft.source.trim(),
    queryHandling: draft.queryHandling,
    applies: draft.applies,
    statusCode: Number(draft.statusCode) as UrlRedirectCreateBody['statusCode'],
    target,
    enabled: draft.enabled,
    note: draft.note.trim() === '' ? null : draft.note.trim(),
  };
}

/** Whether the draft says enough for the live check to be worth asking. */
function checkable(draft: Draft): boolean {
  if (draft.source.trim() === '') return false;
  if (draft.statusCode === '410') return true;
  if (draft.targetKind === 'path') return draft.targetPath.trim() !== '';
  if (draft.targetKind === 'url') return draft.targetUrl.trim() !== '';
  return draft.entityId !== null && draft.entityId !== '';
}

type Load = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

export interface RuleFormProps {
  /** How long the draft must stay unchanged before it is checked. */
  readonly validateDebounceMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 400;

export function RuleForm({ validateDebounceMs = DEFAULT_DEBOUNCE_MS }: RuleFormProps): ReactNode {
  const t = useTranslation('url_redirects');
  const tc = useTranslation('core');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('url_redirects:write');
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirmDialog();
  const editing = id !== undefined;
  const notFoundEntryId = editing ? null : searchParams.get('notFoundEntryId');

  const [stored, setStored] = useState<UrlRedirectRule | null>(null);
  const [load, setLoad] = useState<Load>(editing ? { kind: 'loading' } : { kind: 'ready' });
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState<Draft>(() =>
    editing
      ? EMPTY_DRAFT
      : {
          ...EMPTY_DRAFT,
          // The not-found log opens the form with the address it logged (research R-10).
          source: searchParams.get('source') ?? '',
          salesChannelId: searchParams.get('channelId') ?? '',
        },
  );
  const [baseline, setBaseline] = useState<Draft>(draft);
  const [confirmShadowing, setConfirmShadowing] = useState(false);
  const [flattenChains, setFlattenChains] = useState(false);
  const [check, setCheck] = useState<UrlRedirectValidateResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ issue: ReturnType<typeof issueOfError>; message: string } | null>(null);
  const [channels, setChannels] = useState<Array<{ id: string; code: string }>>([]);
  const channelLanguages = useChannelLanguages(draft.languageCode === '' ? undefined : draft.languageCode);

  useBreadcrumbTrail([{ label: editing ? (stored?.sourceDisplay ?? '') : t('pages.newRule.title') }]);

  useEffect(() => {
    let live = true;
    listChannelStatus()
      .then((rows) => {
        if (live) setChannels(rows.map((row) => ({ id: row.salesChannelId, code: row.code })));
      })
      .catch(() => {
        if (live) setChannels([]);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!editing) return undefined;
    let live = true;
    setLoad({ kind: 'loading' });
    getRule(id)
      .then((rule) => {
        if (!live) return;
        const next = draftOf(rule);
        setStored(rule);
        setDraft(next);
        setBaseline(next);
        setSaveError(null);
        setLoad({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (!live) return;
        const issue = issueOfError(error);
        setLoad({ kind: 'error', message: issue === null ? t('form.loadFailed') : refusalMessage(t, issue) });
      });
    return () => {
      live = false;
    };
  }, [editing, id, reloadKey, t]);

  const body = useMemo(() => ruleBody(draft), [draft]);
  const ready = load.kind === 'ready' && checkable(draft);

  // The live check: one request per pause in typing; an answer to an older draft is dropped.
  useEffect(() => {
    if (!ready) {
      setCheck(null);
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      validateRule(
        {
          ...body,
          ...(editing ? { id } : {}),
          ...(confirmShadowing ? { confirmShadowing: true } : {}),
          ...(flattenChains ? { flattenChains: true } : {}),
        },
        controller.signal,
      )
        .then((answer) => {
          if (!controller.signal.aborted) setCheck(answer);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const issue = issueOfError(error);
          setCheck(issue === null ? null : { refusals: [issue], warnings: [], normalizedSource: null, resolvedTarget: [] });
        });
    }, validateDebounceMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ready, body, editing, id, confirmShadowing, flattenChains, validateDebounceMs]);

  const refusals = check?.refusals ?? [];
  const shadowRefused = refusals.some((issue) => issue.code === 'URL_REDIRECT_SHADOWS_LIVE_PAGE');
  // A chain no flattening removes (a former key, a keep-the-rest prefix) offers nothing to confirm.
  const chainFlattenable = refusals.some(
    (issue) =>
      issue.code === 'URL_REDIRECT_CHAIN' && issue.details?.['unflattenable'] === undefined && issue.details?.['formerKey'] !== true,
  );
  const resolvedAddress = check?.resolvedTarget.find((entry) => entry.location !== null)?.location ?? null;

  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChangesPrompt(canWrite && dirty && !saving);

  const set = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((current) => {
      const next = { ...current, [key]: value };
      // Only an exact rule may require query parameters, and only a prefix keeps the rest.
      if (next.matchType !== 'exact' && next.queryHandling === 'match') return { ...next, queryHandling: 'ignore' };
      if (next.matchType !== 'prefix' && next.keepRemainder) return { ...next, keepRemainder: false };
      return next;
    });
    setSaveError(null);
  }, []);

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canWrite || saving) return;
    setSaving(true);
    setSaveError(null);
    const options = {
      ...(confirmShadowing ? { confirmShadowing: true } : {}),
      ...(flattenChains ? { flattenChains: true } : {}),
    };
    try {
      if (editing && stored !== null) {
        await updateRule(id, { ...body, ...options, expectedVersion: stored.version });
      } else {
        await createRule({ ...body, ...options, ...(notFoundEntryId === null ? {} : { notFoundEntryId }) });
      }
      setBaseline(draft);
      navigate('/url-redirects');
    } catch (error: unknown) {
      const issue = issueOfError(error);
      setSaveError({
        issue,
        message: issue === null ? (error instanceof ApiError ? error.envelope.error.message : t('form.saveFailed')) : '',
      });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!editing) return;
    const ok = await confirm({
      title: t('form.delete.title'),
      message: t('form.delete.confirm'),
      confirmLabel: t('form.delete.action'),
      destructive: true,
      action: () => deleteRule(id),
      describeError: (error) => {
        const issue = issueOfError(error);
        return issue === null ? t('form.delete.failed') : <RefusalItem issue={issue} />;
      },
    });
    if (ok) navigate('/url-redirects');
  };

  const title = editing ? t('pages.editRule.title') : t('pages.newRule.title');
  const disabled = !canWrite || saving;
  const isGone = draft.statusCode === '410';
  const versionConflict = saveError?.issue?.code === 'URL_REDIRECT_VERSION_CONFLICT';

  if (load.kind === 'loading') {
    return (
      <>
        <PageHeader title={title} />
        <DetailSkeleton />
      </>
    );
  }
  if (load.kind === 'error') {
    return (
      <>
        <PageHeader title={title} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{load.message}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RotateCw size={14} aria-hidden="true" />
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const languageOptions = channelLanguages.languages;
  const channelKnown = draft.salesChannelId === '' || channels.some((channel) => channel.id === draft.salesChannelId);

  return (
    <>
      <PageHeader
        title={title}
        actions={
          editing && canWrite ? (
            <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => void remove()}>
              <Trash2 aria-hidden="true" /> {t('form.delete.action')}
            </Button>
          ) : null
        }
      />
      <form noValidate onSubmit={(event) => void save(event)} className="space-y-6">
        <EditorSection title={t('form.section.source')}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label={t('form.field.channel')} hint={t('form.hint.channel')}>
              <Select value={draft.salesChannelId} disabled={disabled} onChange={(e) => set('salesChannelId', e.target.value)}>
                <option value="">{t('form.channel.all')}</option>
                {channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    {channel.code}
                  </option>
                ))}
                {channelKnown ? null : <option value={draft.salesChannelId}>{draft.salesChannelId}</option>}
              </Select>
            </FormField>
            <FormField label={t('form.field.language')} hint={t('form.hint.language')}>
              {channelLanguages.status === 'failed' ? (
                <Input value={draft.languageCode} disabled={disabled} onChange={(e) => set('languageCode', e.target.value.trim())} />
              ) : (
                <Select value={draft.languageCode} disabled={disabled} onChange={(e) => set('languageCode', e.target.value)}>
                  <option value="">{t('form.language.none')}</option>
                  {languageOptions.map((code) => (
                    <option key={code} value={code}>
                      {contentLanguageName(code, language)}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>
            <FormField label={t('form.field.matchType')} hint={matchTypeHints.label(t, draft.matchType)}>
              <Select
                value={draft.matchType}
                disabled={disabled}
                onChange={(e) => set('matchType', e.target.value as Draft['matchType'])}
              >
                {matchTypeLabels.options(t).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField
              label={t('form.field.source')}
              required
              hint={check?.normalizedSource ? t('form.hint.normalizedSource', { source: check.normalizedSource }) : t('form.hint.source')}
            >
              <Input
                value={draft.source}
                disabled={disabled}
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                placeholder="/old-page"
                onChange={(e) => set('source', e.target.value)}
              />
            </FormField>
            <FormField label={t('form.field.queryHandling')} hint={queryHandlingHints.label(t, draft.queryHandling)}>
              <Select
                value={draft.queryHandling}
                disabled={disabled}
                onChange={(e) => set('queryHandling', e.target.value as Draft['queryHandling'])}
              >
                {queryHandlingLabels
                  .options(t)
                  .filter((option) => option.value !== 'match' || draft.matchType === 'exact')
                  .map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
              </Select>
            </FormField>
            <FormField label={t('form.field.applies')} hint={appliesHints.label(t, draft.applies)}>
              <Select value={draft.applies} disabled={disabled} onChange={(e) => set('applies', e.target.value as Draft['applies'])}>
                {appliesLabels.options(t).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
        </EditorSection>

        <EditorSection title={t('form.section.target')}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label={t('form.field.statusCode')} hint={statusCodeHints.label(t, draft.statusCode)}>
              <Select value={draft.statusCode} disabled={disabled} onChange={(e) => set('statusCode', e.target.value as StatusCodeValue)}>
                {STATUS_CODES.map((code) => (
                  <option key={code} value={code}>
                    {statusCodeLabels.label(t, code)}
                  </option>
                ))}
              </Select>
            </FormField>
            {isGone ? (
              <p className="self-end text-sm text-muted-foreground">{t('form.target.gone')}</p>
            ) : (
              <FormField label={t('form.field.targetKind')}>
                <Select value={draft.targetKind} disabled={disabled} onChange={(e) => set('targetKind', e.target.value as TargetKind)}>
                  {TARGET_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {targetKindLabels.label(t, kind)}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
          </div>
          {isGone ? null : (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {draft.targetKind === 'path' ? (
                <>
                  <FormField label={t('form.field.targetPath')} required hint={t('form.hint.targetPath')}>
                    <Input
                      value={draft.targetPath}
                      disabled={disabled}
                      spellCheck={false}
                      autoComplete="off"
                      className="font-mono"
                      placeholder="/new-page"
                      onChange={(e) => set('targetPath', e.target.value)}
                    />
                  </FormField>
                  {draft.matchType === 'prefix' ? (
                    <label className="flex items-center gap-2 self-end pb-2 text-sm">
                      <Checkbox
                        checked={draft.keepRemainder}
                        disabled={disabled}
                        onChange={(e) => set('keepRemainder', e.target.checked)}
                      />
                      {t('form.field.keepRemainder')}
                    </label>
                  ) : null}
                </>
              ) : null}
              {draft.targetKind === 'url' ? (
                <FormField label={t('form.field.targetUrl')} required hint={t('form.hint.targetUrl')}>
                  <Input
                    type="url"
                    value={draft.targetUrl}
                    disabled={disabled}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="https://"
                    onChange={(e) => set('targetUrl', e.target.value)}
                  />
                </FormField>
              ) : null}
              {draft.targetKind === 'entity' ? (
                <>
                  <FormField label={t('form.field.entityType')}>
                    <Select
                      value={draft.entityType}
                      disabled={disabled}
                      onChange={(e) => {
                        set('entityType', e.target.value);
                        set('entityId', null);
                      }}
                    >
                      {entityTypeLabels.options(t).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                      {entityTypeLabels.has(draft.entityType) ? null : <option value={draft.entityType}>{draft.entityType}</option>}
                    </Select>
                  </FormField>
                  <EntityTargetPicker
                    entityType={draft.entityType}
                    entityId={draft.entityId}
                    onChange={(next) => set('entityId', next)}
                    disabled={disabled}
                    resolvedAddress={resolvedAddress}
                  />
                </>
              ) : null}
            </div>
          )}
        </EditorSection>

        <EditorSection title={t('form.section.more')}>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={draft.enabled} disabled={disabled} onChange={(e) => set('enabled', e.target.checked)} />
              {t('form.field.enabled')}
            </label>
            <FormField label={t('form.field.note')}>
              <Textarea value={draft.note} disabled={disabled} rows={2} maxLength={500} onChange={(e) => set('note', e.target.value)} />
            </FormField>
          </div>
        </EditorSection>

        <section aria-label={t('form.check.title')} aria-live="polite" className="space-y-3">
          {check !== null && (check.refusals.length > 0 || check.warnings.length > 0) ? (
            <IssueList refusals={check.refusals} warnings={check.warnings} />
          ) : null}
          {canWrite && (shadowRefused || confirmShadowing) ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={confirmShadowing} onChange={(e) => setConfirmShadowing(e.target.checked)} />
              {t('form.confirmShadowing')}
            </label>
          ) : null}
          {canWrite && (chainFlattenable || flattenChains) ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={flattenChains} onChange={(e) => setFlattenChains(e.target.checked)} />
              {t('form.flattenChains')}
            </label>
          ) : null}
        </section>

        {canWrite ? (
          <StickyFormActions
            desktop="sticky"
            dirty={dirty}
            primary={
              <Button type="submit" disabled={saving} aria-busy={saving || undefined}>
                {saving ? tc('common.state.saving') : t('form.save')}
              </Button>
            }
            secondary={
              <Button type="button" variant="outline" asChild>
                <Link to="/url-redirects">{tc('common.action.cancel')}</Link>
              </Button>
            }
            error={
              saveError === null ? null : (
                <div className="space-y-2">
                  {saveError.issue === null ? <p>{saveError.message}</p> : <RefusalItem issue={saveError.issue} />}
                  {versionConflict ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                      <RotateCw size={14} aria-hidden="true" />
                      {t('form.reload')}
                    </Button>
                  ) : null}
                </div>
              )
            }
          />
        ) : null}
      </form>
      {confirmDialog}
    </>
  );
}
