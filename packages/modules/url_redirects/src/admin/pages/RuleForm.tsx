import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Info, RotateCw } from 'lucide-react';
import type { UrlRedirectChannelStatus, UrlRedirectCreateBody, UrlRedirectIssue, UrlRedirectRule, UrlRedirectValidateResponse } from '@endora-commerce/contracts';
import { ApiError, readReturnTo, useAdminName, useAuth, useDetailResource, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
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
  SettingRow,
  Switch,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import {
  DetailHeaderActions,
  RowActionMenuItem,
  StickyFormActions,
  contentLanguageName,
  useBreadcrumbTrail,
  useChannelLanguages,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { EntityTargetPicker } from '../components/EntityTargetPicker.js';
import { IssueList, RefusalItem, issueOfError, refusalMessage } from '../components/IssueList.js';
import { RemovalMessage } from '../components/RemovalMessage.js';
import { createRule, deleteRule, getRule, listChannelStatus, listTargetEntityTypes, removalWarnings, updateRule, validateRule } from '../lib/api.js';
import { fieldOfIssue, type IssueField } from '../lib/issue-fields.js';
import { LIST_PATH, type RuleNoticeState } from '../lib/routes.js';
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
 *
 * Designer review (T067): a refusal about one field — the old address, the target, the picked
 * entity, the language — is that field's error and is not repeated under the form (M1); the check
 * says while it runs, when it finds nothing and when it could not run (S8); a confirmation lapses
 * once what it confirmed changes (S7); a version conflict re-reads the rule in place (S6). A save
 * or a delete returns to the list at the address it was opened from (`?returnTo=`), telling it
 * what was done (S4).
 *
 * The entity types offered are those `GET /target-entity-types` answers — the types present modules
 * register now (T157) — and a stored type besides. The live check resolves only path and address
 * targets, so an entity target's address is the stored rule's `resolvedTarget` while the target is
 * the stored one (T156), and the search picker names it by the stored rule's `targetLabel` (T159).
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

/** The required fields the draft leaves empty: a save would be refused without saying which. */
function missingFields(draft: Draft): IssueField[] {
  const missing: IssueField[] = [];
  if (draft.source.trim() === '') missing.push('source');
  if (draft.statusCode === '410') return missing;
  if (draft.targetKind === 'entity') {
    if (draft.entityId === null || draft.entityId === '') missing.push('entity');
  } else if ((draft.targetKind === 'url' ? draft.targetUrl : draft.targetPath).trim() === '') {
    missing.push('target');
  }
  return missing;
}

/** What the draft fields a confirmation was given for: changing one of them withdraws it (S7). */
const CONFIRMED_FIELDS: ReadonlySet<keyof Draft> = new Set<keyof Draft>([
  'salesChannelId',
  'languageCode',
  'matchType',
  'source',
  'statusCode',
  'targetKind',
  'targetPath',
  'keepRemainder',
  'targetUrl',
  'entityType',
  'entityId',
]);

type CheckStatus = 'idle' | 'running' | 'done' | 'failed';

export interface RuleFormProps {
  /** How long the draft must stay unchanged before it is checked. */
  readonly validateDebounceMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 400;

export function RuleForm({ validateDebounceMs = DEFAULT_DEBOUNCE_MS }: RuleFormProps): ReactNode {
  const t = useTranslation('url_redirects');
  const tc = useTranslation('core');
  const { language } = useTranslationContext();
  const adminName = useAdminName();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('url_redirects:write');
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirmDialog();
  // From the press of Delete to its question, while what the delete would leave behind is read (T140).
  const [askingRemoval, setAskingRemoval] = useState(false);
  const editing = id !== undefined;
  const notFoundEntryId = editing ? null : searchParams.get('notFoundEntryId');
  // Back to the list as the operator left it; only a path of this application is followed.
  const returnTo = readReturnTo(searchParams);
  const listPath = returnTo !== null && returnTo.startsWith(LIST_PATH) ? returnTo : LIST_PATH;
  const backToList = (state: RuleNoticeState): void => {
    // Replaced, so Back from the list does not return to a form that was just sent.
    void navigate(listPath, { replace: true, state });
  };

  // The stored rule: a first read with nothing to show, then re-reads that keep the form on screen.
  const resource = useDetailResource<UrlRedirectRule>(id ?? '', () => (id === undefined ? Promise.resolve(null) : getRule(id)));
  const stored = editing ? resource.data : null;
  const initialLoading = editing && (resource.initialLoading || (resource.data === null && resource.error === null));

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
  const [checkStatus, setCheckStatus] = useState<CheckStatus>('idle');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ issue: UrlRedirectIssue | null; message: string } | null>(null);
  /** Whether a save was asked for while a required field was empty; those fields then say so until filled. */
  const [requiredShown, setRequiredShown] = useState(false);
  const [focusField, setFocusField] = useState<IssueField | null>(null);
  const [channels, setChannels] = useState<readonly UrlRedirectChannelStatus[]>([]);
  /** `null` while being read; `'failed'` when it could not be. */
  const [entityTypes, setEntityTypes] = useState<readonly string[] | 'failed' | null>(null);
  const channelLanguages = useChannelLanguages(draft.languageCode === '' ? undefined : draft.languageCode);

  const sourceRef = useRef<HTMLInputElement>(null);
  const targetPathRef = useRef<HTMLInputElement>(null);
  const targetUrlRef = useRef<HTMLInputElement>(null);
  /** Around the entity picker: which control it renders depends on the entity type. */
  const entityRef = useRef<HTMLDivElement>(null);
  const languageRef = useRef<HTMLSelectElement & HTMLInputElement>(null);
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const queryHandlingRef = useRef<HTMLSelectElement>(null);

  // A read of the stored rule — the first one, or a reload after a conflict — becomes the draft.
  const [syncedFrom, setSyncedFrom] = useState<UrlRedirectRule | null>(null);
  if (stored !== null && stored !== syncedFrom) {
    const next = draftOf(stored);
    setSyncedFrom(stored);
    setDraft(next);
    setBaseline(next);
    setSaveError(null);
    setConfirmShadowing(false);
    setFlattenChains(false);
  }

  const title = editing ? (canWrite ? t('pages.editRule.title') : t('pages.viewRule.title')) : t('pages.newRule.title');
  // Never an empty crumb: the title stands in until the rule's address is known.
  useBreadcrumbTrail([{ label: editing ? (stored?.sourceDisplay ?? title) : title }]);

  useEffect(() => {
    let live = true;
    listChannelStatus()
      .then((rows) => {
        if (live) setChannels(rows);
      })
      .catch(() => {
        if (live) setChannels([]);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    listTargetEntityTypes()
      .then((types) => {
        if (live) setEntityTypes(types);
      })
      .catch(() => {
        if (live) setEntityTypes('failed');
      });
    return () => {
      live = false;
    };
  }, []);

  // An entity target with nothing picked yet takes a registered type when its own is not one.
  const registeredTypes = Array.isArray(entityTypes) ? (entityTypes as readonly string[]) : null;
  useEffect(() => {
    if (registeredTypes === null || registeredTypes.length === 0) return;
    if (draft.targetKind !== 'entity' || draft.entityId !== null || registeredTypes.includes(draft.entityType)) return;
    const first = registeredTypes[0] as string;
    setDraft((current) => ({ ...current, entityType: first }));
  }, [registeredTypes, draft.targetKind, draft.entityId, draft.entityType]);

  const body = useMemo(() => ruleBody(draft), [draft]);
  const ready = !initialLoading && (!editing || syncedFrom !== null) && checkable(draft);

  // The live check: one request per pause in typing; an answer to an older draft is dropped.
  useEffect(() => {
    if (!ready) {
      setCheck(null);
      setCheckStatus('idle');
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setCheckStatus('running');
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
          if (controller.signal.aborted) return;
          setCheck(answer);
          setCheckStatus('done');
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const issue = issueOfError(error);
          if (issue === null) {
            // A network failure or a server error says nothing about the rule: never "no problems".
            setCheck(null);
            setCheckStatus('failed');
          } else {
            setCheck({ refusals: [issue], warnings: [], normalizedSource: null, resolvedTarget: [] });
            setCheckStatus('done');
          }
        });
    }, validateDebounceMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ready, body, editing, id, confirmShadowing, flattenChains, validateDebounceMs]);

  const isGone = draft.statusCode === '410';
  const refusals = check?.refusals ?? [];
  const warnings = check?.warnings ?? [];

  // M1: a refusal about a field on screen is that field's error, once; the rest stay with the form.
  const placeOf = (issue: UrlRedirectIssue): IssueField | null => {
    const field = fieldOfIssue(issue);
    if (field === 'target' && (isGone || draft.targetKind === 'entity')) return null;
    if (field === 'entity' && (isGone || draft.targetKind !== 'entity')) return null;
    return field;
  };
  const fieldErrors = new Map<IssueField, { codes: Set<string>; messages: string[] }>();
  const addFieldError = (field: IssueField, issue: UrlRedirectIssue): void => {
    const entry = fieldErrors.get(field) ?? { codes: new Set<string>(), messages: [] };
    if (entry.codes.has(issue.code)) return;
    entry.codes.add(issue.code);
    entry.messages.push(refusalMessage(t, issue));
    fieldErrors.set(field, entry);
  };
  const formRefusals: UrlRedirectIssue[] = [];
  for (const issue of refusals) {
    const field = placeOf(issue);
    if (field === null) formRefusals.push(issue);
    else addFieldError(field, issue);
  }
  const saveField = saveError?.issue ? placeOf(saveError.issue) : null;
  if (saveError?.issue && saveField !== null) addFieldError(saveField, saveError.issue);
  const missing = requiredShown ? missingFields(draft) : [];
  const errorOf = (field: IssueField): string | undefined =>
    missing.includes(field) ? tc('common.validation.required') : fieldErrors.get(field)?.messages.join(' ');

  const shadowRefused = refusals.some((issue) => issue.code === 'URL_REDIRECT_SHADOWS_LIVE_PAGE');
  // A chain no flattening removes (a former key, a keep-the-rest prefix) offers nothing to confirm.
  const chainFlattenable = refusals.some(
    (issue) =>
      issue.code === 'URL_REDIRECT_CHAIN' && issue.details?.['unflattenable'] === undefined && issue.details?.['formerKey'] !== true,
  );
  // The live check answers no address for an entity; the stored rule has one for its own target,
  // and its name when the owner names it for this operator (T159).
  const storedTarget = stored?.target;
  const isStoredEntity =
    storedTarget?.kind === 'entity' &&
    draft.targetKind === 'entity' &&
    draft.entityType === storedTarget.entityType &&
    draft.entityId === storedTarget.entityId;
  const storedAddress = isStoredEntity ? (stored?.resolvedTarget?.find((entry) => entry.location !== null)?.location ?? null) : null;
  const storedLabel = isStoredEntity ? (stored?.targetLabel ?? null) : null;
  const resolvedAddress = check?.resolvedTarget.find((entry) => entry.location !== null)?.location ?? storedAddress;
  const typeOptions = registeredTypes === null ? [] : [...registeredTypes];
  if (!typeOptions.includes(draft.entityType)) typeOptions.push(draft.entityType);

  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChangesPrompt(canWrite && dirty && !saving);

  // A refusal at *Query string* opens the folded section it is in, at the check and again at a save.
  const queryRefused = fieldErrors.has('queryHandling');
  useEffect(() => {
    if ((queryRefused || focusField === 'queryHandling') && advancedRef.current !== null) advancedRef.current.open = true;
  }, [queryRefused, focusField]);

  // A save refused for one field sends focus there, once the field is enabled again.
  useEffect(() => {
    if (focusField === null || saving) return;
    const target =
      focusField === 'source'
        ? sourceRef.current
        : focusField === 'language'
          ? languageRef.current
          : focusField === 'target'
            ? (targetPathRef.current ?? targetUrlRef.current)
            : focusField === 'entity'
              ? entityRef.current?.querySelector<HTMLElement>('input, button')
              : queryHandlingRef.current;
    target?.focus();
    setFocusField(null);
  }, [focusField, saving]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    // S7: what was confirmed is no longer what is on screen.
    if (CONFIRMED_FIELDS.has(key) && draft[key] !== value) {
      setConfirmShadowing(false);
      setFlattenChains(false);
    }
    setDraft((current) => {
      const next = { ...current, [key]: value };
      // Only an exact rule may require query parameters, and only a prefix keeps the rest.
      if (next.matchType !== 'exact' && next.queryHandling === 'match') return { ...next, queryHandling: 'ignore' };
      if (next.matchType !== 'prefix' && next.keepRemainder) return { ...next, keepRemainder: false };
      return next;
    });
    setSaveError(null);
  };

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canWrite || saving) return;
    const empty = missingFields(draft);
    if (empty.length > 0) {
      setRequiredShown(true);
      setFocusField(empty[0] ?? null);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const options = {
      ...(confirmShadowing ? { confirmShadowing: true } : {}),
      ...(flattenChains ? { flattenChains: true } : {}),
    };
    try {
      const saved =
        editing && stored !== null
          ? await updateRule(id, { ...body, ...options, expectedVersion: stored.version })
          : await createRule({ ...body, ...options, ...(notFoundEntryId === null ? {} : { notFoundEntryId }) });
      setBaseline(draft);
      backToList({ urlRedirectNotice: { kind: 'saved', source: saved.sourceDisplay } });
    } catch (error: unknown) {
      const issue = issueOfError(error);
      setSaveError({
        issue,
        message: issue === null ? (error instanceof ApiError ? error.envelope.error.message : t('form.saveFailed')) : '',
      });
      const field = issue === null ? null : placeOf(issue);
      if (field !== null) setFocusField(field);
    } finally {
      setSaving(false);
    }
  };

  // S6: the conflict is resolved by reading the rule again, with the form kept on screen.
  const reload = async (): Promise<void> => {
    await resource.refresh();
    sourceRef.current?.focus();
  };

  const remove = async (): Promise<void> => {
    if (!editing || askingRemoval) return;
    // The menu has handed the focus back to "More", which cannot keep it while it is busy.
    const trigger = document.activeElement;
    setAskingRemoval(true);
    const left = await removalWarnings({ ids: [id], action: 'delete' });
    setAskingRemoval(false);
    // Once "More" is rendered free again: the question gives the focus back to what had it.
    await new Promise((rendered) => setTimeout(rendered));
    if (document.activeElement === document.body && trigger instanceof HTMLElement) trigger.focus();
    const ok = await confirm({
      title: t('form.delete.title'),
      message: <RemovalMessage question={t('form.delete.confirm')} warnings={left} />,
      confirmLabel: t('form.delete.action'),
      destructive: true,
      action: () => deleteRule(id),
      describeError: (error) => {
        const issue = issueOfError(error);
        return issue === null ? t('form.delete.failed') : <RefusalItem issue={issue} />;
      },
    });
    if (ok) backToList({ urlRedirectNotice: { kind: 'deleted', source: stored?.sourceDisplay ?? draft.source } });
  };

  const disabled = !canWrite || saving;
  // A refusal the check already lists above the buttons is not told twice: the save only says it was not done.
  const listedAbove = saveError?.issue !== undefined && saveError?.issue !== null && formRefusals.some((issue) => issue.code === saveError.issue?.code);
  const versionConflict = saveError?.issue?.code === 'URL_REDIRECT_VERSION_CONFLICT';

  if (initialLoading) {
    return (
      <>
        <PageHeader title={title} />
        <DetailSkeleton tabs={false} />
      </>
    );
  }
  if (editing && resource.data === null) {
    const issue = issueOfError(resource.error);
    return (
      <>
        <PageHeader title={title} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{issue === null ? t('form.loadFailed') : refusalMessage(t, issue)}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resource.refreshing}
              aria-busy={resource.refreshing || undefined}
              onClick={() => void resource.refresh()}
            >
              <RotateCw size={14} aria-hidden="true" />
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const languageOptions = channelLanguages.languages;
  const channelKnown = draft.salesChannelId === '' || channels.some((channel) => channel.salesChannelId === draft.salesChannelId);
  // Folded unless the stored rule already uses it; the operator's own toggling is left alone.
  const advancedOpen = baseline.queryHandling !== 'ignore' || baseline.applies !== 'always';
  const refreshFailed = editing && resource.error !== null && !resource.refreshing;
  const nothingFound = checkStatus === 'done' && refusals.length === 0 && warnings.length === 0;

  return (
    <>
      <PageHeader
        title={title}
        actions={
          editing && canWrite ? (
            <DetailHeaderActions moreDisabled={saving} moreBusy={askingRemoval}>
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
      {refreshFailed ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{t('form.loadFailed')}</AlertDescription>
        </Alert>
      ) : null}
      <form noValidate onSubmit={(event) => void save(event)} className="space-y-6" {...resource.busyProps}>
        <EditorSection title={t('form.section.source')}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField
              label={t('form.field.source')}
              required
              error={errorOf('source')}
              hint={check?.normalizedSource ? t('form.hint.normalizedSource', { source: check.normalizedSource }) : t('form.hint.source')}
              help={t('form.help.source')}
            >
              <Input
                ref={sourceRef}
                value={draft.source}
                disabled={disabled}
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                placeholder="/old-page"
                onChange={(e) => set('source', e.target.value)}
              />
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
            <FormField label={t('form.field.channel')} hint={t('form.hint.channel')}>
              <Select value={draft.salesChannelId} disabled={disabled} onChange={(e) => set('salesChannelId', e.target.value)}>
                <option value="">{t('form.channel.all')}</option>
                {channels.map((channel) => (
                  <option key={channel.salesChannelId} value={channel.salesChannelId}>
                    {adminName(channel.name, channel.code)}
                  </option>
                ))}
                {channelKnown ? null : <option value={draft.salesChannelId}>{t('channel.unknown')}</option>}
              </Select>
            </FormField>
            <FormField
              label={t('form.field.language')}
              error={errorOf('language')}
              hint={channelLanguages.status === 'failed' ? t('form.hint.languageFreeText') : t('form.hint.language')}
              help={t('form.help.language')}
            >
              {channelLanguages.status === 'failed' ? (
                <Input
                  ref={languageRef}
                  value={draft.languageCode}
                  disabled={disabled}
                  onChange={(e) => set('languageCode', e.target.value.trim())}
                />
              ) : (
                <Select ref={languageRef} value={draft.languageCode} disabled={disabled} onChange={(e) => set('languageCode', e.target.value)}>
                  <option value="">{t('form.language.none')}</option>
                  {languageOptions.map((code) => (
                    <option key={code} value={code}>
                      {contentLanguageName(code, language)}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>
          </div>
          <details ref={advancedRef} className="border-t border-border pt-3" open={advancedOpen}>
            <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t('form.section.advanced')}
            </summary>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <FormField
                label={t('form.field.queryHandling')}
                error={errorOf('queryHandling')}
                hint={queryHandlingHints.label(t, draft.queryHandling)}
              >
                <Select
                  ref={queryHandlingRef}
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
          </details>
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
                  <FormField label={t('form.field.targetPath')} required error={errorOf('target')} hint={t('form.hint.targetPath')}>
                    <Input
                      ref={targetPathRef}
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
                <FormField label={t('form.field.targetUrl')} required error={errorOf('target')} hint={t('form.hint.targetUrl')}>
                  <Input
                    ref={targetUrlRef}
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
                  <FormField label={t('form.field.entityType')} hint={entityTypes === 'failed' ? t('form.entityTypes.failed') : undefined}>
                    <Select
                      value={draft.entityType}
                      disabled={disabled}
                      onChange={(e) => {
                        set('entityType', e.target.value);
                        set('entityId', null);
                      }}
                    >
                      {typeOptions.map((type) => (
                        <option key={type} value={type}>
                          {entityTypeLabels.label(t, type)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <div ref={entityRef}>
                    <EntityTargetPicker
                      entityType={draft.entityType}
                      entityId={draft.entityId}
                      onChange={(next) => set('entityId', next)}
                      disabled={disabled}
                      resolvedAddress={resolvedAddress}
                      storedLabel={storedLabel}
                      error={errorOf('entity') ?? null}
                    />
                  </div>
                </>
              ) : null}
            </div>
          )}
        </EditorSection>

        <EditorSection title={t('form.section.more')}>
          <div className="grid gap-4 md:grid-cols-2">
            <SettingRow label={t('form.field.enabled')} hint={t('form.hint.enabled')}>
              <Switch checked={draft.enabled} disabled={disabled} onCheckedChange={(next) => set('enabled', next)} />
            </SettingRow>
            <FormField label={t('form.field.note')}>
              <Textarea value={draft.note} disabled={disabled} rows={2} maxLength={500} onChange={(e) => set('note', e.target.value)} />
            </FormField>
          </div>
        </EditorSection>

        <section aria-label={t('form.check.title')} aria-live="polite" className="space-y-3">
          {checkStatus === 'running' ? <p className="text-sm text-muted-foreground">{t('form.check.running')}</p> : null}
          {checkStatus === 'failed' ? (
            <p className="flex gap-2 text-sm text-[var(--warn-soft-fg)]">
              <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{t('form.check.failed')}</span>
            </p>
          ) : null}
          {nothingFound ? (
            <p className="flex gap-2 text-sm text-muted-foreground">
              <CheckCircle2 size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{t('form.check.clear')}</span>
            </p>
          ) : null}
          {formRefusals.length > 0 || warnings.length > 0 ? <IssueList refusals={formRefusals} warnings={warnings} /> : null}
          {canWrite && (shadowRefused || confirmShadowing) ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={confirmShadowing} disabled={saving} onChange={(e) => setConfirmShadowing(e.target.checked)} />
              {t('form.confirmShadowing')}
            </label>
          ) : null}
          {canWrite && (chainFlattenable || flattenChains) ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={flattenChains} disabled={saving} onChange={(e) => setFlattenChains(e.target.checked)} />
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
                <Link to={listPath}>{tc('common.action.cancel')}</Link>
              </Button>
            }
            error={
              saveError === null || saveField !== null ? null : (
                <div className="space-y-2">
                  {saveError.issue === null ? <p>{saveError.message}</p> : listedAbove ? <p>{t('form.saveRefusedAbove')}</p> : <RefusalItem issue={saveError.issue} />}
                  {versionConflict ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={resource.refreshing}
                      aria-busy={resource.refreshing || undefined}
                      onClick={() => void reload()}
                    >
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
