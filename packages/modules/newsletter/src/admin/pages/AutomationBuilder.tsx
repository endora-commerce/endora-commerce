import { useEffect, useId, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import type {
  AutomationDetail,
  AutomationStep,
  AutomationTriggerType,
  NewsletterCustomField,
  NewsletterTag,
  ReentryPolicy,
} from '@endora-commerce/contracts';
import { cn, isDraftEqual, randomUUID, useAuth } from '@endora-commerce/admin-kit/lib';
import { UnsavedChangesHint, useChannelLanguages, useSalesChannelOptions, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Button,
  EditorSection,
  FormField,
  InlineStatus,
  Input,
  PageHeader,
  Select,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import {
  EmailSubjectWithVariables,
  EmailVariablesProvider,
  listEmailTemplatesForApply,
  loadEmailTemplateCanvas,
  saveCanvasAsEmailTemplate,
} from '@endora-commerce/page-builder-admin/email';
import { NewsletterEmailEditorPane } from '../components/NewsletterEmailEditorPane.js';
import { ignoreLoadCompletion } from '@endora-commerce/page-builder-admin';
import { newsletterVariables } from '../email-variables.js';
import { newsletterClient } from '../api/newsletter-client.js';
import { automationReentryHintKeys, automationReentryLabels, automationTriggerLabels } from '../lib/labels.js';
import { StrayVariables } from '../components/StrayVariables.js';
import { SalesChannelField, channelMissingNotice, severalChannels } from '../components/SalesChannelField.js';
import { TagChoice } from '../components/TagChoice.js';

const emptyData: Data = { root: { props: {} }, content: [] };

/** `id` tells a step from the others after an edit: a subscriber waiting in the automation goes on from theirs (issue #3169). */
type LocalStep =
  | { id: string; type: 'send'; subject: string; content: Data }
  | { id: string; type: 'wait'; days: number };

/** The report of an automation, in the order it is read. */
const RUN_COUNTS = ['active', 'completed', 'cancelled', 'expired'] as const;

const newSendStep = (): LocalStep => ({ id: randomUUID(), type: 'send', subject: '', content: emptyData });

function toApiSteps(steps: LocalStep[]): AutomationStep[] {
  return steps.map((s) =>
    s.type === 'send'
      ? { id: s.id, type: 'send', subject: s.subject, content: s.content as Record<string, unknown> }
      : { id: s.id, type: 'wait', days: s.days },
  );
}

function fromApiSteps(steps: AutomationStep[]): LocalStep[] {
  return steps.map((s, index) => {
    // The server names every step; the fallback only keeps the list keyed.
    const id = s.id ?? `step-${index}`;
    if (s.type === 'wait') return { id, type: 'wait', days: s.days };
    return {
      id,
      type: 'send',
      subject: s.subject,
      content: (s.content as Data) ?? emptyData,
    };
  });
}

/** What a save sends, from the builder's fields (issue #1461: what `dirty` compares). */
interface AutomationDraft {
  name: string;
  language: string;
  salesChannelId: string | null;
  triggerType: AutomationTriggerType;
  triggerTagIds: string[];
  reentryPolicy: ReentryPolicy;
  steps: LocalStep[];
}

const blankDraft: AutomationDraft = {
  name: '',
  language: 'en-US',
  salesChannelId: null,
  triggerType: 'all',
  triggerTagIds: [],
  reentryPolicy: 'once',
  steps: [newSendStep()],
};

/** `assumedChannelId` stands for a channel that is not stored: filling it in is no change of the operator's. */
function draftOf(detail: AutomationDetail | null, assumedChannelId: string | null): AutomationDraft {
  if (!detail) return { ...blankDraft, salesChannelId: assumedChannelId };
  return {
    name: detail.name,
    language: detail.language,
    salesChannelId: detail.salesChannelId ?? assumedChannelId,
    triggerType: detail.triggerType,
    triggerTagIds: detail.triggerTagIds,
    reentryPolicy: detail.reentryPolicy,
    steps: fromApiSteps(detail.steps),
  };
}

export function AutomationBuilder(): React.ReactElement {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const t = useTranslation('newsletter');
  const tc = useTranslation('core');
  const { language: uiLanguage } = useTranslationContext();
  const canWrite = hasPermission('newsletter:write');

  const [detail, setDetail] = useState<AutomationDetail | null>(null);
  const [tags, setTags] = useState<NewsletterTag[]>([]);
  const [customFields, setCustomFields] = useState<NewsletterCustomField[]>([]);
  const [name, setName] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [chosenChannelId, setSalesChannelId] = useState<string | null>(null);
  const channels = useSalesChannelOptions('/api/v1/admin/newsletter/sales-channels', hasPermission('newsletter:read'));
  // A new automation starts with the default channel, named, and one stored without a channel gets it when it is saved
  // in a shop with one. In a shop with several it keeps none until somebody chooses.
  const defaultChannelId = channels.channels.find((channel) => channel.systemDefault)?.id ?? null;
  const assumedChannelId = isNew || !severalChannels(channels) ? defaultChannelId : null;
  const salesChannelId = chosenChannelId ?? assumedChannelId;
  // Saved before the channels are known, an automation that names none would be stored without one.
  const savable = Boolean(chosenChannelId) || channels.status === 'ready';
  const { languages } = useChannelLanguages(language);
  const [triggerType, setTriggerType] = useState<AutomationTriggerType>('all');
  const [triggerTagIds, setTriggerTagIds] = useState<string[]>([]);
  const [reentryPolicy, setReentryPolicy] = useState<ReentryPolicy>('once');
  const reentryName = useId();
  const [steps, setSteps] = useState<LocalStep[]>(blankDraft.steps);
  const [error, setError] = useState<string | null>(null);
  const status = useInlineStatus();

  useEffect(() => {
    newsletterClient.listTags().then((r) => setTags(r.items)).catch(() => undefined);
    newsletterClient
      .listCustomFields()
      .then((r) => setCustomFields(r.items))
      .catch(() => undefined);
    if (!isNew && id) {
      newsletterClient
        .getAutomation(id)
        .then((a) => {
          setDetail(a);
          setName(a.name);
          setLanguage(a.language || 'en-US');
          setSalesChannelId(a.salesChannelId);
          setTriggerType(a.triggerType);
          setTriggerTagIds(a.triggerTagIds);
          setReentryPolicy(a.reentryPolicy);
          setSteps(fromApiSteps(a.steps));
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    }
  }, [id, isNew]);

  function move(idx: number, dir: -1 | 1): void {
    setSteps((prev) => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j]!, next[idx]!];
      return next;
    });
  }

  async function save(): Promise<AutomationDetail | null> {
    setError(null);
    try {
      const payload = {
        name,
        triggerType,
        triggerTagIds,
        language,
        reentryPolicy,
        steps: toApiSteps(steps),
      };
      const saved = isNew
        ? await newsletterClient.createAutomation({ ...payload, ...(salesChannelId ? { salesChannelId } : {}) })
        : await newsletterClient.updateAutomation(id!, { ...payload, salesChannelId, expectedVersion: detail!.version });
      setDetail(saved);
      setSalesChannelId(saved.salesChannelId);
      status.show(t('common.saved'));
      if (isNew) navigate(`/newsletter/automations/${saved.id}`, { replace: true });
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  async function activate(): Promise<void> {
    const saved = (await save()) ?? detail;
    if (!saved) return;
    try {
      const a = await newsletterClient.activateAutomation(saved.id, saved.version);
      setDetail(a);
      status.show(t('automation.activated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Issue #1461 (CONTENT-02) — the fields and every step against the last saved automation.
  const dirty =
    (isNew || detail !== null) &&
    !isDraftEqual({ name, language, salesChannelId, triggerType, triggerTagIds, reentryPolicy, steps }, draftOf(detail, assumedChannelId));
  // A "Saved" that outlives the next edit would contradict the unsaved hint beside it.
  const { clear: clearStatus } = status;
  useEffect(() => {
    if (dirty) clearStatus();
  }, [dirty, clearStatus]);
  const unsavedGuard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite && savable ? async () => (await save()) !== null : undefined,
    onDiscard: () => {
      const saved = draftOf(detail, assumedChannelId);
      setName(saved.name);
      setLanguage(saved.language);
      setSalesChannelId(saved.salesChannelId);
      setTriggerType(saved.triggerType);
      setTriggerTagIds(saved.triggerTagIds);
      setReentryPolicy(saved.reentryPolicy);
      setSteps(saved.steps);
    },
  });

  if (!hasPermission('newsletter:read')) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const sendsOnActivation = detail?.sendsOnActivation ?? 0;
  const variables = newsletterVariables(customFields.map((f) => ({ key: f.key, label: f.label })));

  return (
    <div className="space-y-4">
      <PageHeader
        title={isNew ? t('automations.new') : name || t('automation.titleFallback')}
        back={{ label: t('automation.back'), to: '/newsletter/automations' }}
        actions={
          canWrite ? (
            <>
              <InlineStatus {...status.props} />
              <UnsavedChangesHint dirty={dirty} />
              <Button variant="outline" disabled={!savable} onClick={() => void save()}>
                {tc('common.action.save')}
              </Button>
              {sendsOnActivation > 0 ? (
                <span id="automation-due" className="text-sm text-muted-foreground">
                  {t('automations.sendsOnActivation', { count: new Intl.NumberFormat(uiLanguage).format(sendsOnActivation) })}
                </span>
              ) : null}
              <Button disabled={!savable} aria-describedby={sendsOnActivation > 0 ? 'automation-due' : undefined} onClick={() => void activate()}>
                {t('automations.action.activate')}
              </Button>
            </>
          ) : null
        }
      />
      {canWrite ? null : (
        <Alert>
          <AlertDescription>{t('common.readOnly')}</AlertDescription>
        </Alert>
      )}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {canWrite && !savable && channels.status === 'error' ? (
        <Alert variant="destructive">
          <AlertDescription className="space-y-2">
            <p>{tc('methodSalesChannels.loadError')}</p>
            <Button type="button" variant="outline" size="sm" onClick={channels.retry}>
              {tc('methodSalesChannels.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {canWrite ? <StrayVariables content={steps.map((step) => (step.type === 'send' ? [step.subject, step.content] : null))} /> : null}

      <EditorSection chrome="card" title={t('automation.trigger.title')} contentClassName="space-y-4">
        <FormField label={t('automation.field.name')} className="max-w-md">
          <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canWrite} />
        </FormField>
        <FormField label={t('automation.field.language')} className="max-w-[12rem]">
          <Select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={!canWrite}>
            {languages.map((code) => <option key={code} value={code}>{code}</option>)}
          </Select>
        </FormField>
        {channels.channels.length > 1 || (chosenChannelId && chosenChannelId !== defaultChannelId && channels.status !== 'loading') ? (
          <SalesChannelField
            options={channels}
            value={salesChannelId}
            onChange={setSalesChannelId}
            empty={salesChannelId ? null : t('automation.field.salesChannel.choose')}
            note={channelMissingNotice(channels, salesChannelId, t) ?? t('automation.field.salesChannel.note')}
            disabled={!canWrite}
            t={t}
          />
        ) : null}
        <FormField label={t('automation.field.trigger')} className="max-w-xs">
          <Select
            value={triggerType}
            onChange={(e) => {
              const next = e.target.value as AutomationTriggerType;
              setTriggerType(next);
              // Narrowing to a single tag keeps the first one chosen (#1533).
              if (next === 'tag') setTriggerTagIds((prev) => prev.slice(0, 1));
            }}
            disabled={!canWrite}
          >
            {automationTriggerLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        {triggerType === 'tag' || triggerType === 'tag_list' ? (
          <TagChoice
            mode={triggerType === 'tag' ? 'one' : 'many'}
            label={t('automation.field.triggerTags')}
            tags={tags}
            value={triggerTagIds}
            onChange={setTriggerTagIds}
            disabled={!canWrite}
          />
        ) : null}
        {/*
          Issue #2466 — whether a subscriber can enter the automation again. Each
          option is a whole `<label>` row (Fitts's Law); its accessible name is the
          title alone and the one-line consequence under it is its description.
        */}
        <FormField label={t('automation.field.reentry')} group>
          <div className="space-y-1">
            {automationReentryLabels.options(t).map((option) => {
              const titleId = `${reentryName}-${option.value}-title`;
              const hintId = `${reentryName}-${option.value}-hint`;
              return (
                <label
                  key={option.value}
                  className={cn(
                    'flex min-h-11 items-start gap-2 text-sm sm:min-h-8',
                    canWrite ? 'cursor-pointer' : 'cursor-not-allowed',
                  )}
                >
                  <input
                    type="radio"
                    name={reentryName}
                    value={option.value}
                    checked={reentryPolicy === option.value}
                    onChange={() => setReentryPolicy(option.value)}
                    disabled={!canWrite}
                    aria-labelledby={titleId}
                    aria-describedby={hintId}
                    className={cn(
                      'mt-0.5 h-4 w-4 shrink-0 accent-primary',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                      'disabled:cursor-not-allowed disabled:opacity-50',
                    )}
                  />
                  <span>
                    <span id={titleId} className="block font-medium">
                      {option.label}
                    </span>
                    <span id={hintId} className="block text-xs text-muted-foreground">
                      {t(automationReentryHintKeys[option.value])}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </FormField>
      </EditorSection>

      {detail ? (
        <EditorSection chrome="card" title={t('automation.runs.title')}>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            {RUN_COUNTS.map((count) => (
              <div key={count}>
                <dt className="text-muted-foreground">{t(`automation.runs.${count}`)}</dt>
                <dd className="tabular-nums">{new Intl.NumberFormat(uiLanguage).format(detail.runs[count])}</dd>
              </div>
            ))}
          </dl>
          {detail.runs.cancelled > 0 ? <p className="text-sm text-muted-foreground">{t('automation.runs.cancelledHint')}</p> : null}
          {detail.runs.expired > 0 ? <p className="text-sm text-muted-foreground">{t('automation.runs.expiredHint')}</p> : null}
        </EditorSection>
      ) : null}

      <EmailVariablesProvider variables={variables}>
        <EditorSection chrome="card" title={t('automation.steps.title')} contentClassName="space-y-4">
          {/*
            DS-03 (#1533): the steps are one list divided by rules, not a
            bordered box per step inside the card (Common Region) — an ordered
            list, because the order is the automation.
          */}
          {detail?.status === 'paused' ? (
            <p className="text-sm text-muted-foreground">{t('automation.steps.pausedHint')}</p>
          ) : null}
          {steps.length > 0 ? (
            <ol className="divide-y">
              {steps.map((step, idx) => (
                <li key={step.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">
                      {t(step.type === 'send' ? 'automation.step.send' : 'automation.step.wait', { index: idx + 1 })}
                    </span>
                    {canWrite ? (
                      <span className="flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={idx === 0}
                          aria-label={t('automation.step.moveUp', { index: idx + 1 })}
                          onClick={() => move(idx, -1)}
                        >
                          <span aria-hidden="true">↑</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={idx === steps.length - 1}
                          aria-label={t('automation.step.moveDown', { index: idx + 1 })}
                          onClick={() => move(idx, 1)}
                        >
                          <span aria-hidden="true">↓</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('automation.step.remove', { index: idx + 1 })}
                          onClick={() => setSteps((p) => p.filter((_, i) => i !== idx))}
                        >
                          <span aria-hidden="true">✕</span>
                        </Button>
                      </span>
                    ) : null}
                  </div>
                  {step.type === 'send' ? (
                    <>
                      <FormField label={t('automation.step.subject')}>
                        {(control) => (
                          <EmailSubjectWithVariables
                            id={control.id}
                            describedBy={control['aria-describedby']}
                            value={step.subject}
                            onChange={(subject) =>
                              setSteps((p) => p.map((s, i) => (i === idx && s.type === 'send' ? { ...s, subject } : s)))
                            }
                            disabled={!canWrite}
                          />
                        )}
                      </FormField>
                      <NewsletterEmailEditorPane
                        editorKey={`automation:${id ?? 'new'}:step:${step.id}:${language}`}
                        // Issue #3034 — what the canvas completes while it loads is no edit.
                        onLoadNormalized={ignoreLoadCompletion}
                        data={step.content}
                        onChange={(content) =>
                          setSteps((p) => p.map((s, i) => (i === idx && s.type === 'send' ? { ...s, content } : s)))
                        }
                        previewLanguage={language}
                        // Issue #3238 — a reader's canvas reports nothing, so the automation is never changed.
                        readOnly={!canWrite}
                        {...(canWrite
                          ? {
                              onSaveAsTemplate: async (
                                meta: { name: string; code: string },
                                canvasData: Data,
                              ) => {
                                await saveCanvasAsEmailTemplate({
                                  ...meta,
                                  data: canvasData,
                                  languages: [language],
                                  activeLanguage: language,
                                });
                              },
                            }
                          : {})}
                        onListTemplatesForApply={() => listEmailTemplatesForApply(null)}
                        onResolveTemplateLayout={(templateId) => loadEmailTemplateCanvas(templateId, language)}
                      />
                    </>
                  ) : (
                    <FormField label={t('automation.step.days')} className="max-w-[10rem]">
                      <Input
                        type="number"
                        min={1}
                        value={step.days}
                        onChange={(e) =>
                          setSteps((p) =>
                            p.map((s, i) => (i === idx && s.type === 'wait' ? { ...s, days: Number(e.target.value) } : s)),
                          )
                        }
                        disabled={!canWrite}
                      />
                    </FormField>
                  )}
                </li>
              ))}
            </ol>
          ) : null}
          {canWrite ? (
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSteps((p) => [...p, newSendStep()])}
              >
                {t('automation.step.addSend')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setSteps((p) => [...p, { id: randomUUID(), type: 'wait', days: 1 }])}>
                {t('automation.step.addWait')}
              </Button>
            </div>
          ) : null}
        </EditorSection>
      </EmailVariablesProvider>
      {unsavedGuard.dialog}
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default AutomationBuilder;
