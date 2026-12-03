import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  NEWSLETTER_CONSENT_CODE_RE,
  type InlineRichText,
  type NewsletterConsentDefinition,
  type NewsletterConsentType,
} from '@endora-commerce/contracts';
import { ApiError, isDraftEqual, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  MethodSalesChannelsField,
  UnsavedChangesHint,
  salesChannelIdsToSubmit,
  useSalesChannelOptions,
  useUnsavedChangesGuard,
} from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  EditorSection,
  FormField,
  InlineStatus,
  Input,
  PageHeader,
  Select,
  TabPanel,
  Tabs,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { InlineRichTextEditor } from '@endora-commerce/cms-components/components/InlineRichTextEditor';
import { PageBuilderFieldText } from '@endora-commerce/page-builder-admin';
import '@endora-commerce/cms-components/styles.css';
import { newsletterClient } from '../api/newsletter-client.js';
import { consentTypeLabels } from '../lib/labels.js';

const LIST_ROUTE = '/newsletter/consents';
const TEXTS_TABS = 'newsletter-consent-texts';

/** What a save sends, from the editor's fields — and what `dirty` compares. */
interface ConsentDraft {
  code: string;
  type: NewsletterConsentType;
  required: boolean;
  active: boolean;
  salesChannelIds: string[];
  texts: Record<string, InlineRichText>;
}

const blankDraft: ConsentDraft = {
  code: '',
  type: 'marketing',
  required: false,
  active: true,
  salesChannelIds: [],
  texts: {},
};

function draftOf(consent: NewsletterConsentDefinition | null): ConsentDraft {
  if (!consent) return blankDraft;
  return {
    code: consent.code,
    type: consent.type,
    required: consent.required,
    active: consent.active,
    salesChannelIds: [...consent.salesChannelIds].sort(),
    texts: consent.texts,
  };
}

/** A document with at least one non-blank text node. */
function hasText(document: InlineRichText | undefined): boolean {
  return (document?.content[0].content ?? []).some((node) => node.type === 'text' && node.text.trim().length > 0);
}

/** The languages that hold text; an emptied language is left out and becomes untranslated. */
function filledTexts(texts: Record<string, InlineRichText>): Record<string, InlineRichText> {
  return Object.fromEntries(Object.entries(texts).filter(([, document]) => hasText(document)));
}

/** Router state a caller may hand the *new* route (FR-021): the text to start from. */
function prefillFrom(state: unknown): InlineRichText | null {
  const candidate = (state as { prefillText?: unknown } | null)?.prefillText;
  return candidate && typeof candidate === 'object' && (candidate as { type?: unknown }).type === 'doc'
    ? (candidate as InlineRichText)
    : null;
}

/**
 * One newsletter consent (`specs/196-newsletter-consents/` FR-001, FR-021).
 *
 * Its code is fixed once created — records and signup blocks name it. Its text
 * is one rich paragraph per storefront language: the platform's default
 * language comes first and is required, every other language is optional and
 * falls back to the default on the storefront. No channel chosen means every
 * channel.
 *
 * `/newsletter/consents/new` reads `state.prefillText` — a signup block's
 * former consent label, handed over by the block's settings — into the default
 * language, for the operator to review before saving.
 */
export function ConsentEditorPage(): React.ReactElement {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const location = useLocation();
  const navigate = useNavigate();
  const t = useTranslation('newsletter');
  const tc = useTranslation('core');
  const { hasPermission } = useAuth();
  const canRead = hasPermission('newsletter:read');
  const canWrite = hasPermission('newsletter:write');
  const prefill = useMemo(() => (isNew ? prefillFrom(location.state) : null), [isNew, location.state]);

  const [consent, setConsent] = useState<NewsletterConsentDefinition | null>(null);
  const [defaultLanguage, setDefaultLanguage] = useState<string | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [draft, setDraft] = useState<ConsentDraft>(blankDraft);
  const [tab, setTab] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [missingDefault, setMissingDefault] = useState(false);
  const [codeInvalid, setCodeInvalid] = useState(false);
  const status = useInlineStatus();
  const channels = useSalesChannelOptions('/api/v1/admin/newsletter/sales-channels', canRead);

  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    newsletterClient
      .listConsents()
      .then((list) => {
        if (!alive) return;
        setDefaultLanguage(list.defaultLanguage);
        setLanguages(list.languages);
        setTab((current) => current || list.defaultLanguage);
        if (prefill) setDraft((current) => ({ ...current, texts: { [list.defaultLanguage]: prefill } }));
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)));
    if (!isNew && id) {
      newsletterClient
        .getConsent(id)
        .then((loaded) => {
          if (!alive) return;
          setConsent(loaded);
          setDraft(draftOf(loaded));
        })
        .catch((err: unknown) => alive && setError(err instanceof ApiError ? err.envelope.error.message : String(err)));
    }
    return (): void => {
      alive = false;
    };
  }, [id, isNew, canRead, prefill]);

  // The default language first, then the active storefront languages, then any
  // language the consent still holds text in that is no longer active.
  const tabLanguages = useMemo(() => {
    if (defaultLanguage === null) return [];
    const rest = [...languages, ...Object.keys(draft.texts)].filter((language) => language !== defaultLanguage);
    return [defaultLanguage, ...new Set(rest)];
  }, [defaultLanguage, languages, draft.texts]);

  const baseline = useMemo(() => draftOf(consent), [consent]);
  const comparable = (d: ConsentDraft): ConsentDraft => ({
    ...d,
    salesChannelIds: [...d.salesChannelIds].sort(),
    texts: filledTexts(d.texts),
  });
  const dirty = (isNew || consent !== null) && !isDraftEqual(comparable(draft), comparable(baseline));
  const { clear: clearStatus } = status;
  useEffect(() => {
    if (dirty) clearStatus();
  }, [dirty, clearStatus]);

  async function save(): Promise<boolean> {
    setError(null);
    if (defaultLanguage === null) return false;
    const invalidCode = isNew && !NEWSLETTER_CONSENT_CODE_RE.test(draft.code);
    const noDefault = !hasText(draft.texts[defaultLanguage]);
    setCodeInvalid(invalidCode);
    setMissingDefault(noDefault);
    if (noDefault) setTab(defaultLanguage);
    if (invalidCode || noDefault) return false;
    const texts = filledTexts(draft.texts);
    const salesChannelIds = salesChannelIdsToSubmit(channels, draft.salesChannelIds);
    try {
      if (isNew) {
        const created = await newsletterClient.createConsent({
          code: draft.code,
          type: draft.type,
          texts,
          required: draft.required,
          active: draft.active,
          salesChannelIds: salesChannelIds ?? [],
        });
        setConsent(created);
        setDraft(draftOf(created));
        status.show(t('common.saved'));
        navigate(`${LIST_ROUTE}/${created.id}`, { replace: true });
      } else {
        const updated = await newsletterClient.updateConsent(consent!.id, {
          expectedVersion: consent!.version,
          type: draft.type,
          texts,
          required: draft.required,
          active: draft.active,
          ...(salesChannelIds === undefined ? {} : { salesChannelIds }),
        });
        setConsent(updated);
        setDraft(draftOf(updated));
        status.show(t('common.saved'));
      }
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : String(err));
      return false;
    }
  }

  const unsavedGuard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite ? save : undefined,
    onDiscard: () => setDraft(baseline),
  });

  if (!canRead) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const update = (patch: Partial<ConsentDraft>): void => setDraft((current) => ({ ...current, ...patch }));
  const textLabel = t('consents.field.text', { language: tab });

  return (
    <div className="space-y-4">
      <PageHeader
        title={isNew ? t('consents.new') : consent?.code || t('consents.edit.title')}
        back={{ label: t('consents.back'), to: LIST_ROUTE }}
        actions={
          canWrite ? (
            <>
              <InlineStatus {...status.props} />
              <UnsavedChangesHint dirty={dirty} />
              <Button onClick={() => void save()}>{tc('common.action.save')}</Button>
            </>
          ) : null
        }
      />
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {consent && !consent.reviewed ? (
        <Alert variant="warning" live="off">
          <AlertDescription>{t('consents.notReviewedNotice')}</AlertDescription>
        </Alert>
      ) : null}
      {prefill ? (
        <Alert live="off">
          <AlertDescription>{t('consents.prefilled')}</AlertDescription>
        </Alert>
      ) : null}

      <EditorSection chrome="card" title={t('consents.settings.title')} contentClassName="space-y-4">
        <div className="flex flex-wrap items-start gap-3">
          <FormField
            label={t('consents.field.code')}
            hint={isNew ? t('consents.field.codeHint') : undefined}
            error={codeInvalid ? t('consents.codeInvalid') : undefined}
            className="w-full max-w-sm"
          >
            <Input
              value={draft.code}
              onChange={(e) => update({ code: e.target.value })}
              readOnly={!isNew}
              disabled={!canWrite && isNew}
              className="font-mono"
            />
          </FormField>
          <FormField label={t('consents.field.type')} className="w-full max-w-[12rem]">
            <Select
              value={draft.type}
              onChange={(e) => update({ type: e.target.value as NewsletterConsentType })}
              disabled={!canWrite}
            >
              {consentTypeLabels.options(t).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.required}
              onChange={(e) => update({ required: e.target.checked })}
              disabled={!canWrite}
            />
            {t('consents.field.required')}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.active}
              onChange={(e) => update({ active: e.target.checked })}
              disabled={!canWrite}
            />
            {t('consents.field.active')}
          </label>
        </div>
        <MethodSalesChannelsField
          options={channels}
          value={draft.salesChannelIds}
          onChange={(next) => update({ salesChannelIds: next })}
          disabled={!canWrite}
        />
      </EditorSection>

      <EditorSection chrome="card" title={t('consents.text.title')} contentClassName="space-y-3">
        <p className="text-sm text-muted-foreground">{t('consents.text.help')}</p>
        {tabLanguages.length > 0 ? (
          <>
            <Tabs
              idBase={TEXTS_TABS}
              aria-label={t('consents.text.tabs')}
              value={tab}
              onValueChange={setTab}
              items={tabLanguages.map((language) => ({
                value: language,
                label: language === defaultLanguage ? t('consents.text.defaultTab', { language }) : language,
              }))}
            />
            <TabPanel idBase={TEXTS_TABS} value={tab}>
              <div className="space-y-2">
                {/* The page builder's own toolbar copy, in the admin language. */}
                <PageBuilderFieldText>
                  <InlineRichTextEditor
                    key={tab}
                    label={textLabel}
                    value={draft.texts[tab] ?? null}
                    onChange={(next) => update({ texts: { ...draft.texts, [tab]: next } })}
                    readOnly={!canWrite}
                  />
                </PageBuilderFieldText>
                {missingDefault && tab === defaultLanguage ? (
                  <p role="alert" className="text-sm text-destructive">
                    {t('consents.text.missingDefault', { language: defaultLanguage })}
                  </p>
                ) : null}
                {tab !== defaultLanguage && !hasText(draft.texts[tab]) ? (
                  <p className="text-xs text-muted-foreground">
                    {t('consents.text.fallback', { language: defaultLanguage ?? '' })}
                  </p>
                ) : null}
              </div>
            </TabPanel>
          </>
        ) : null}
      </EditorSection>
      {unsavedGuard.dialog}
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default ConsentEditorPage;
