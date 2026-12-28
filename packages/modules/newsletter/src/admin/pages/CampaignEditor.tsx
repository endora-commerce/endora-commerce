import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import { AlertTriangle } from 'lucide-react';
import type {
  CampaignDetail,
  CampaignGroupMember,
  CampaignStatus,
  CampaignTargetType,
  NewsletterCustomField,
  NewsletterTag,
} from '@endora-commerce/contracts';
import { ApiError, isDraftEqual, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ConfirmDialog, UnsavedChangesHint, contentLanguageName, useChannelLanguages, useSalesChannelOptions, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  EditorSection,
  FormField,
  InlineStatus,
  Input,
  MultiCombobox,
  PageHeader,
  Select,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import {
  EmailEditorPane,
  EmailSubjectWithVariables,
  EmailVariablesProvider,
  listEmailTemplatesForApply,
  loadEmailTemplateCanvas,
  saveCanvasAsEmailTemplate,
} from '@endora-commerce/page-builder-admin/email';
import { ignoreLoadCompletion } from '@endora-commerce/page-builder-admin';
import { newsletterVariables } from '../email-variables.js';
import { newsletterClient } from '../api/newsletter-client.js';
import { campaignTargetLabels } from '../lib/labels.js';
import { StrayVariables } from '../components/StrayVariables.js';
import { TagChoice } from '../components/TagChoice.js';
import { useAudienceEstimate } from '../lib/use-audience-estimate.js';

const CHANNEL_FILTER_HELP = 'campaign-channel-filter-help';

const emptyData: Data = { root: { props: {} }, content: [] };

/** What a save sends, from the editor's fields (issue #1461: what `dirty` compares). */
interface CampaignDraft {
  name: string;
  language: string;
  subject: string;
  content: Data;
  targetType: CampaignTargetType;
  targetTagIds: string[];
  salesChannelId: string | null;
  audienceByChannel: boolean;
  audienceByLanguage: boolean;
}

const blankDraft: CampaignDraft = {
  name: '',
  language: 'en-US',
  subject: '',
  content: emptyData,
  targetType: 'all',
  targetTagIds: [],
  salesChannelId: null,
  audienceByChannel: false,
  audienceByLanguage: false,
};

function draftOf(campaign: CampaignDetail | null): CampaignDraft {
  if (!campaign) return blankDraft;
  return {
    name: campaign.name,
    language: campaign.language,
    subject: campaign.subject,
    content: asData(campaign.content),
    targetType: campaign.targetType,
    targetTagIds: campaign.targetTagIds,
    salesChannelId: campaign.salesChannelId,
    audienceByChannel: campaign.audienceByChannel,
    audienceByLanguage: campaign.audienceByLanguage,
  };
}

/** Whether two manual groups hold the same subscribers, whatever their order. */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

/**
 * Narrowing an audience to a single tag keeps the first tag chosen rather than
 * dropping them all (Tesler's Law: the editor does the trimming, issue #1533).
 */
function tagsForTarget(targetType: CampaignTargetType, tagIds: readonly string[]): string[] {
  return targetType === 'tag' ? tagIds.slice(0, 1) : [...tagIds];
}

/** Why a subscriber is left out, in the order the editor says it. */
const LEFT_OUT = ['otherChannel', 'channelUnknown', 'consentMissing', 'languageUnknown'] as const;

/** The statuses a campaign can still be sent from — where a missing provider matters. */
const SENDABLE: ReadonlySet<CampaignStatus> = new Set(['draft', 'scheduled']);

/** What the editor says after *Send*, by the status the campaign came back in (issue #1394). */
const SEND_NOTICE: Partial<Record<CampaignStatus, string>> = {
  sent: 'campaign.send.notice.sent',
  partially_failed: 'campaign.send.notice.partiallyFailed',
  failed: 'campaign.send.notice.failed',
};

function asData(content: Record<string, unknown> | undefined): Data {
  if (!content || typeof content !== 'object') return emptyData;
  return content as Data;
}

/**
 * The words the send confirmation uses for a campaign's audience (issue #1462):
 * which kind of audience, and — for tag targeting — the tags by name, so the
 * operator reads the target they chose rather than a mode.
 */
function describeAudience(
  campaign: Pick<CampaignDetail, 'targetType' | 'targetTagIds' | 'salesChannelId' | 'language' | 'audienceByChannel' | 'audienceByLanguage'>,
  channelName: (id: string) => string,
  tags: readonly Pick<NewsletterTag, 'id' | 'name'>[],
  t: (key: string, params?: Record<string, string>) => string,
  uiLanguage: string,
): string {
  let audience: string;
  if (campaign.targetType === 'all') audience = t('campaign.send.audience.all');
  else if (campaign.targetType === 'group') audience = t('campaign.send.audience.group');
  else {
    const names = campaign.targetTagIds.map((id) => tags.find((tag) => tag.id === id)?.name ?? id);
    audience = t('campaign.send.audience.tag', { tags: names.join(', ') });
  }
  if (campaign.audienceByChannel && campaign.salesChannelId) {
    audience = t('campaign.send.filter.channel', { audience, channel: channelName(campaign.salesChannelId) });
  }
  if (campaign.audienceByLanguage) audience = t('campaign.send.filter.language', { audience, language: contentLanguageName(campaign.language, uiLanguage) });
  return audience;
}

export function CampaignEditor(): React.ReactElement {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const t = useTranslation('newsletter');
  const tc = useTranslation('core');
  const { language: uiLanguage, tPlural } = useTranslationContext();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('newsletter:write');

  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [tags, setTags] = useState<NewsletterTag[]>([]);
  const [customFields, setCustomFields] = useState<NewsletterCustomField[]>([]);
  // The manual group (#1533): who can be picked (the active subscribers, at
  // most 200), who is in it as saved, and what the picker holds now. An
  // existing campaign's group is read before it can be edited; until it is,
  // the picker is locked, so a save never replaces a group it has not seen.
  const [subscribers, setSubscribers] = useState<CampaignGroupMember[]>([]);
  const [subscribersLoading, setSubscribersLoading] = useState(true);
  const [groupMembers, setGroupMembers] = useState<CampaignGroupMember[]>([]);
  const [savedGroupIds, setSavedGroupIds] = useState<string[]>([]);
  const [targetSubscriberIds, setTargetSubscriberIds] = useState<string[]>([]);
  const [groupState, setGroupState] = useState<'loading' | 'ready' | 'unavailable'>(isNew ? 'ready' : 'loading');
  const [name, setName] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState<Data>(emptyData);
  const [targetType, setTargetType] = useState<CampaignTargetType>('all');
  const [targetTagIds, setTargetTagIds] = useState<string[]>([]);
  const [salesChannelId, setSalesChannelId] = useState<string | null>(null);
  const [audienceByChannel, setAudienceByChannel] = useState(false);
  const [audienceByLanguage, setAudienceByLanguage] = useState(false);
  const channels = useSalesChannelOptions('/api/v1/admin/newsletter/sales-channels', hasPermission('newsletter:read'));
  const [error, setError] = useState<string | null>(null);
  const status = useInlineStatus();
  // The saved campaign the send confirmation is asking about, while it is open.
  const [sendTarget, setSendTarget] = useState<CampaignDetail | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Issue #1394 — whether a send would be refused for want of a provider;
  // `null` until known, and left unknown when it cannot be read (the send
  // itself still checks).
  const [providerConfigured, setProviderConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    newsletterClient.listTags().then((r) => setTags(r.items)).catch(() => undefined);
    newsletterClient
      .listCustomFields()
      .then((r) => setCustomFields(r.items))
      .catch(() => undefined);
    newsletterClient
      .listSubscribers({ status: 'active', pageSize: 200 })
      .then((r) => setSubscribers(r.items.map((s) => ({ id: s.id, email: s.email }))))
      .catch(() => undefined)
      .finally(() => setSubscribersLoading(false));
    Promise.resolve()
      .then(() => newsletterClient.getProvider())
      .then((provider) => setProviderConfigured(provider.configured))
      .catch(() => undefined);
    if (!isNew && id) {
      newsletterClient
        .getCampaignGroup(id)
        .then((group) => {
          const ids = group.items.map((m) => m.id);
          setGroupMembers(group.items);
          setSavedGroupIds(ids);
          setTargetSubscriberIds(ids);
          setGroupState('ready');
        })
        .catch(() => setGroupState('unavailable'));
      newsletterClient
        .getCampaign(id)
        .then((c) => {
          setCampaign(c);
          setName(c.name);
          setLanguage(c.language);
          setSubject(c.subject);
          setContent(asData(c.content));
          setTargetType(c.targetType);
          setTargetTagIds(c.targetTagIds);
          setSalesChannelId(c.salesChannelId);
          setAudienceByChannel(c.audienceByChannel);
          setAudienceByLanguage(c.audienceByLanguage);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    }
  }, [id, isNew]);

  async function save(): Promise<CampaignDetail | null> {
    setError(null);
    try {
      const payload = {
        name,
        language,
        subject,
        content: content as Record<string, unknown>,
        targetType,
        targetTagIds,
        audienceByChannel,
        audienceByLanguage,
      };
      const writeGroup =
        targetType === 'group' && groupState === 'ready' && (isNew || !sameMembers(targetSubscriberIds, savedGroupIds));
      const saveGroup = async (campaignId: string): Promise<CampaignDetail> => {
        const grouped = await newsletterClient.setCampaignGroup(campaignId, targetSubscriberIds);
        setSavedGroupIds(targetSubscriberIds);
        return grouped;
      };
      let saved: CampaignDetail;
      if (isNew) {
        saved = await newsletterClient.createCampaign({ ...payload, ...(salesChannelId ? { salesChannelId } : {}) });
        if (writeGroup) saved = await saveGroup(saved.id);
      } else {
        // The group first: a scheduled campaign is only saved while its filters reach somebody.
        if (writeGroup) await saveGroup(id!);
        saved = await newsletterClient.updateCampaign(id!, { ...payload, salesChannelId, expectedVersion: campaign!.version });
      }
      setCampaign(saved);
      status.show(t('common.saved'));
      if (isNew) navigate(`/newsletter/campaigns/${saved.id}`, { replace: true });
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  /**
   * *Send* saves first — the confirmation must describe what will go out — and
   * then asks (issue #1462). A failed save stops here with its error on the
   * page, rather than sending the last saved version behind the operator's
   * back; an audience that reaches nobody is refused before anything is asked.
   */
  async function requestSend(): Promise<void> {
    const saved = await save();
    if (!saved) return;
    // The dialog is the answer to *Send*; a "Saved." notice beside it is noise.
    status.clear();
    if (saved.audienceEstimate === 0) {
      setError(t('campaign.send.noAudience'));
      return;
    }
    setSendError(null);
    setSendTarget(saved);
  }

  const formatCount = (n: number): string => new Intl.NumberFormat(uiLanguage).format(n);

  async function confirmSend(target: CampaignDetail): Promise<void> {
    setSending(true);
    setSendError(null);
    try {
      const sent = await newsletterClient.sendCampaign(target.id, target.version);
      setCampaign(sent);
      setSendTarget(null);
      status.show(t(SEND_NOTICE[sent.status] ?? 'campaign.send.notice.queued'));
    } catch (err) {
      // The error stays in the dialog, next to the button that will retry it.
      setSendError(err instanceof ApiError ? err.envelope.error.message : t('campaign.send.failed'));
    } finally {
      setSending(false);
    }
  }

  /** The name of a channel, also of one that is switched off or deleted since. */
  function channelName(channelId: string): string {
    const channel = channels.channels.find((c) => c.id === channelId);
    if (!channel) return channels.status === 'ready' ? t('campaign.field.salesChannel.missing') : channelId;
    return channel.active ? channel.label : t('campaign.field.salesChannel.inactive', { name: channel.label });
  }

  function sendConfirmation(target: CampaignDetail): React.ReactNode {
    const audience = describeAudience(target, channelName, tags, t, uiLanguage);
    const subjectText = target.subject;
    if (target.audienceEstimate === null) {
      return (
        <ConfirmDialog
          title={t('campaign.send.title')}
          message={t('campaign.send.messageUnknown', { subject: subjectText, audience })}
          confirmLabel={t('campaign.send.confirmUnknown')}
          destructive
          busy={sending}
          error={sendError}
          onConfirm={() => void confirmSend(target)}
          onCancel={() => setSendTarget(null)}
        />
      );
    }
    const count = formatCount(target.audienceEstimate);
    return (
      <ConfirmDialog
        title={t('campaign.send.title')}
        message={tPlural('newsletter', 'campaign.send.message', target.audienceEstimate, { subject: subjectText, count, audience })}
        confirmLabel={tPlural('newsletter', 'campaign.send.confirm', target.audienceEstimate, { count })}
        destructive
        busy={sending}
        error={sendError}
        onConfirm={() => void confirmSend(target)}
        onCancel={() => setSendTarget(null)}
      />
    );
  }

  // Issue #1461 (CONTENT-02) — the fields and canvas against the last saved campaign.
  const current: CampaignDraft = { name, language, subject, content, targetType, targetTagIds, salesChannelId, audienceByChannel, audienceByLanguage };
  const groupChanged = targetType === 'group' && !sameMembers(targetSubscriberIds, savedGroupIds);
  const dirty = (isNew || campaign !== null) && (groupChanged || !isDraftEqual(current, draftOf(campaign)));
  // A "Saved" that outlives the next edit would contradict the unsaved hint beside it.
  const { clear: clearStatus } = status;
  useEffect(() => {
    if (dirty) clearStatus();
  }, [dirty, clearStatus]);
  const unsavedGuard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite ? async () => (await save()) !== null : undefined,
    onDiscard: () => {
      const saved = draftOf(campaign);
      setName(saved.name);
      setLanguage(saved.language);
      setSubject(saved.subject);
      setContent(saved.content);
      setTargetType(saved.targetType);
      setTargetTagIds(saved.targetTagIds);
      setSalesChannelId(saved.salesChannelId);
      setAudienceByChannel(saved.audienceByChannel);
      setAudienceByLanguage(saved.audienceByLanguage);
      setTargetSubscriberIds(savedGroupIds);
    },
  });

  const sendable = campaign === null ? isNew : SENDABLE.has(campaign.status);
  const estimate = useAudienceEstimate({
    targetType,
    targetTagIds,
    ...(targetType === 'group' ? { subscriberIds: targetSubscriberIds } : {}),
    salesChannelId,
    language,
    audienceByChannel,
    audienceByLanguage,
  }, sendable && (targetType !== 'group' || groupState === 'ready'));

  // Issue #1463 — the languages the shop's channels offer, not a free-text code.
  const { languages } = useChannelLanguages(language);

  if (!hasPermission('newsletter:read')) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const manyChannels = channels.channels.length > 1;

  const variables = newsletterVariables(customFields.map((f) => ({ key: f.key, label: f.label })));
  // A member who is no longer active is not offered, but stays a named chip.
  const offered = new Set(subscribers.map((s) => s.id));
  const subscriberOptions = [...subscribers, ...groupMembers.filter((m) => !offered.has(m.id))].map((s) => ({
    value: s.id,
    label: s.email,
  }));

  return (
    <div className="space-y-4">
      <PageHeader
        title={isNew ? t('campaigns.new') : name || t('campaign.titleFallback')}
        back={{ label: t('campaign.back'), to: '/newsletter/campaigns' }}
        actions={
          <>
            {canWrite ? (
              <>
                <InlineStatus {...status.props} />
                <UnsavedChangesHint dirty={dirty} />
              </>
            ) : null}
            {/* Statistics are a read (`newsletter:read`), offered to a reader too (issue #3238). */}
            {!isNew ? (
              <Button asChild variant="outline">
                <Link to={`/newsletter/campaigns/${id}/stats`}>{t('campaign.action.stats')}</Link>
              </Button>
            ) : null}
            {canWrite ? (
              <>
                <Button variant="outline" onClick={() => void save()}>
                  {tc('common.action.save')}
                </Button>
                <Button onClick={() => void requestSend()} disabled={sending}>
                  {t('campaign.action.send')}
                </Button>
              </>
            ) : null}
          </>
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
      {campaign?.status === 'failed' || campaign?.status === 'partially_failed' ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t(`campaign.failure.${campaign.failureReason ?? (campaign.status === 'failed' ? 'unknown' : 'partial')}`)}{' '}
            <Link to={`/newsletter/campaigns/${campaign.id}/stats`} className="underline underline-offset-2">
              {t('campaign.failure.stats')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {campaign?.status === 'sent' && campaign.failureReason === 'audience_empty' ? (
        <Alert variant="warning">
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertDescription>{t('campaign.failure.audience_empty')}</AlertDescription>
        </Alert>
      ) : null}
      {canWrite && providerConfigured === false && (isNew || (campaign !== null && SENDABLE.has(campaign.status))) ? (
        <Alert variant="warning">
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertDescription>
            {t('campaign.provider.missing')}{' '}
            <Link to="/settings?group=newsletter" className="underline underline-offset-2">
              {t('campaign.provider.missingLink')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {canWrite && (campaign === null || SENDABLE.has(campaign.status)) ? <StrayVariables content={[subject, content]} /> : null}
      {/*
        Settings first, then the content (#1462, #1533 — Serial Position): what
        the campaign is, in which language, under which subject and to whom are
        decided before composing, and the content card holds only the canvas.
      */}
      <EditorSection chrome="card" title={t('campaign.settings.title')} contentClassName="space-y-4">
        <div className="flex flex-wrap items-start gap-3">
          <FormField label={t('campaign.field.name')} className="w-full max-w-md">
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canWrite} />
          </FormField>
          <FormField label={t('campaign.field.language')} className="w-full max-w-xs">
            <Select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={!canWrite}>
              {languages.map((code) => (
                <option key={code} value={code}>
                  {contentLanguageName(code, uiLanguage)}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
        {/* A shop with one channel has nothing to choose. */}
        {manyChannels || salesChannelId ? (
          <FormField label={t('campaign.field.salesChannel')} hint={t('campaign.field.salesChannel.hint')} className="max-w-md">
            <Select
              value={salesChannelId ?? ''}
              onChange={(e) => {
                setSalesChannelId(e.target.value || null);
                if (!e.target.value) setAudienceByChannel(false);
              }}
              disabled={!canWrite}
            >
              <option value="">{t('campaign.field.salesChannel.none')}</option>
              {channels.channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channelName(channel.id)}
                </option>
              ))}
              {salesChannelId && !channels.channels.some((channel) => channel.id === salesChannelId) ? (
                <option value={salesChannelId}>{channelName(salesChannelId)}</option>
              ) : null}
            </Select>
          </FormField>
        ) : null}
        <EmailVariablesProvider variables={variables}>
          <FormField label={t('campaign.field.subject')}>
            {(control) => (
              <EmailSubjectWithVariables
                id={control.id}
                describedBy={control['aria-describedby']}
                value={subject}
                onChange={setSubject}
                disabled={!canWrite}
              />
            )}
          </FormField>
        </EmailVariablesProvider>
        <FormField label={t('campaign.field.audience')} className="max-w-xs">
          <Select
            value={targetType}
            onChange={(e) => {
              const next = e.target.value as CampaignTargetType;
              setTargetType(next);
              setTargetTagIds((prev) => tagsForTarget(next, prev));
            }}
            disabled={!canWrite}
          >
            {campaignTargetLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        {targetType === 'tag' || targetType === 'tag_list' ? (
          tags.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('campaign.audience.noTags')}{' '}
              <Link to="/newsletter/tags" className="underline">
                {t('campaign.audience.createTags')}
              </Link>
            </p>
          ) : (
            <TagChoice
              mode={targetType === 'tag' ? 'one' : 'many'}
              label={t(targetType === 'tag' ? 'campaign.audience.tag' : 'campaign.audience.tags')}
              tags={tags}
              value={targetTagIds}
              onChange={setTargetTagIds}
              disabled={!canWrite}
            />
          )
        ) : null}
        {targetType === 'group' ? (
          !subscribersLoading && subscriberOptions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('campaign.audience.noSubscribers')}</p>
          ) : (
            <FormField
              label={t('campaign.audience.subscribers')}
              {...(groupState === 'unavailable'
                ? { description: t('campaign.audience.groupUnavailable') }
                : { hint: t('campaign.audience.selected', { count: targetSubscriberIds.length }) })}
              className="max-w-2xl"
            >
              {(control) => (
                <MultiCombobox
                  id={control.id}
                  ariaDescribedBy={control['aria-describedby']}
                  options={subscriberOptions}
                  value={targetSubscriberIds}
                  onChange={setTargetSubscriberIds}
                  loading={subscribersLoading || groupState === 'loading'}
                  disabled={!canWrite || groupState !== 'ready'}
                  placeholder={t('campaign.audience.searchSubscribers')}
                  emptyMessage={t('campaign.audience.noMatch')}
                />
              )}
            </FormField>
          )
        ) : null}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('campaign.filter.legend')}</legend>
          {manyChannels || salesChannelId ? (
            <div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={audienceByChannel}
                  onChange={(e) => setAudienceByChannel(e.target.checked)}
                  disabled={!canWrite || !salesChannelId}
                  {...(salesChannelId ? {} : { 'aria-describedby': CHANNEL_FILTER_HELP })}
                />
                {t('campaign.filter.channel')}
              </label>
              {salesChannelId ? null : (
                <p id={CHANNEL_FILTER_HELP} className="pl-6 text-sm text-muted-foreground">
                  {t('campaign.filter.channel.choose')}
                </p>
              )}
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={audienceByLanguage}
              onChange={(e) => setAudienceByLanguage(e.target.checked)}
              disabled={!canWrite}
            />
            {t('campaign.filter.language', { language: contentLanguageName(language, uiLanguage) })}
          </label>
          {sendable && manyChannels ? (
            <div className="space-y-1 text-sm">
              <p>{t('campaign.filter.channel.always')}</p>
              {audienceByChannel ? null : <p>{t('campaign.filter.channel.off')}</p>}
            </div>
          ) : null}
        </fieldset>
        {/* Read out when it changes, as the choices above do not move the focus. */}
        <div role="status" className="space-y-1 text-sm">
          {estimate.status === 'loading' ? <p className="text-muted-foreground">{t('campaign.estimate.loading')}</p> : null}
          {estimate.status === 'failed' ? <p>{t('campaign.estimate.failed')}</p> : null}
          {estimate.status === 'ready' ? (
            <>
              <p className="font-medium">
                {tPlural('newsletter', 'campaign.estimate.count', estimate.estimate.count, { count: formatCount(estimate.estimate.count) })}
              </p>
              {LEFT_OUT.filter((reason) => estimate.estimate.leftOut[reason] > 0).map((reason) => (
                <p key={reason} className="text-muted-foreground">
                  {t(`campaign.estimate.${reason}`, { count: formatCount(estimate.estimate.leftOut[reason]) })}
                </p>
              ))}
            </>
          ) : null}
        </div>
      </EditorSection>

      <EmailVariablesProvider variables={variables}>
        <EditorSection chrome="card" title={t('campaign.content.title')}>
          <EmailEditorPane
            editorKey={`campaign:${id ?? 'new'}:${language}`}
            // Issue #3034 — what the canvas completes while it loads is no edit.
            onLoadNormalized={ignoreLoadCompletion}
            data={content}
            onChange={setContent}
            builderContext="newsletter"
            previewLanguage={language}
            // Issue #3238 — a reader's canvas reports nothing, so the campaign is never changed.
            readOnly={!canWrite}
            {...(canWrite
              ? {
                  onSaveAsTemplate: async (meta: { name: string; code: string }, canvasData: Data) => {
                    await saveCanvasAsEmailTemplate({
                      ...meta,
                      data: canvasData,
                      languages: [language || 'en-US'],
                      activeLanguage: language || null,
                    });
                  },
                }
              : {})}
            onListTemplatesForApply={() => listEmailTemplatesForApply(null)}
            onResolveTemplateLayout={(templateId) => loadEmailTemplateCanvas(templateId, language || null)}
          />
        </EditorSection>
      </EmailVariablesProvider>

      {sendTarget ? sendConfirmation(sendTarget) : null}
      {unsavedGuard.dialog}
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default CampaignEditor;
