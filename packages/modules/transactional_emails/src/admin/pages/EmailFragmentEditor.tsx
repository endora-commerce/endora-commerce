import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import type { EmailBlockDetail, EmailTemplateDetail } from '@endora-commerce/contracts';
import { isDraftEqual, preferredContentLanguage, useAuth } from '@endora-commerce/admin-kit/lib';
import { UnsavedChangesHint, contentLanguageName, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Label, PageHeader, SaveButtonGroup, Select } from '@endora-commerce/admin-kit/ui';
import { transactionalEmailsClient } from '../api/transactional-emails-client.js';
import {
  EmailVariablesProvider,
  mergeEmailVariables,
  saveCanvasAsEmailTemplate,
  listEmailTemplatesForApply,
  loadEmailTemplateCanvas,
} from '@endora-commerce/page-builder-admin/email';
import { ignoreLoadCompletion, PageBuilderEditorLayout } from '@endora-commerce/page-builder-admin';
import { EmailEditorPane } from '../components/EmailEditorPane.js';

const emptyData: Data = { root: { props: {} }, content: [] };

type Detail = EmailBlockDetail | EmailTemplateDetail;

/**
 * The languages the picker offers (issue #3776): the ones the API says the block or template may
 * be written in — its own and the sales channels' content languages — then any it holds that no
 * channel offers any more, so its text stays reachable, and the one on screen should it be
 * neither — a select must be able to show its own value.
 */
function languagesOf(detail: Detail | null, current: string): string[] {
  const offered = [...(detail?.editableLanguages ?? [])];
  for (const tag of [...(detail?.languages ?? []), current]) {
    if (tag && !offered.includes(tag)) offered.push(tag);
  }
  return offered;
}

export interface EmailFragmentEditorProps {
  kind: 'block' | 'template';
}

/**
 * In-admin content editor for a reusable email block or template (feature 047,
 * US3). Editing a fragment's content updates every email that embeds it.
 *
 * Laid out in the shell every Page Builder editor shares, in its panel-less
 * shape: the one field beside the canvas is the language, and that says which
 * content is on the canvas, so it stays on the row above it.
 */
export function EmailFragmentEditor({ kind }: EmailFragmentEditorProps): React.ReactElement {
  const t = useTranslation('transactional_emails');
  const { language: adminLanguage } = useTranslationContext();
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('transactional_emails:write');

  const [detail, setDetail] = useState<Detail | null>(null);
  const [language, setLanguage] = useState('');
  const [content, setContent] = useState<Data>(emptyData);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = kind === 'block'
        ? await transactionalEmailsClient.getBlock(id)
        : await transactionalEmailsClient.getTemplate(id);
      setDetail(d);
      // Issue #3241 — the operator's own language where the content exists in it.
      const written = d.languages.filter((code) => d.content[code] !== undefined);
      const firstLang = language || preferredContentLanguage(written, adminLanguage) || d.languages[0] || 'en-US';
      setLanguage(firstLang);
      setContent((d.content[firstLang] as Data) ?? emptyData);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [id, kind, language, adminLanguage]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, kind]);

  const switchLanguage = (lang: string): void => {
    setLanguage(lang);
    setContent((detail?.content[lang] as Data) ?? emptyData);
  };

  const save = async (): Promise<boolean> => {
    if (!detail) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = { content, expectedVersion: detail.version };
      const updated = kind === 'block'
        ? await transactionalEmailsClient.putBlockContent(id, language, body)
        : await transactionalEmailsClient.putTemplateContent(id, language, body);
      setDetail(updated);
      setNotice(t('editor.saved'));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveAndExit = async (): Promise<void> => {
    if (await save()) {
      navigate(kind === 'block' ? '/transactional-emails/blocks' : '/transactional-emails/templates');
    }
  };

  // Issue #1461 (CONTENT-02) — the canvas against the language's saved content.
  // A language switch replaces the canvas, so it asks first too.
  // Issue #3776 — a language with no text yet opens on an empty canvas, never on another
  // language's text, and says that saving adds it.
  const unwritten = detail !== null && language !== '' && detail.content[language] === undefined;
  const dirty = detail !== null && !isDraftEqual(content, (detail.content[language] as Data | undefined) ?? emptyData);
  const unsavedGuard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite ? save : undefined,
    onDiscard: () => setContent((detail?.content[language] as Data | undefined) ?? emptyData),
  });

  if (!hasPermission('transactional_emails:read')) {
    return (
      <Alert>
        <AlertDescription>{t('editor.noPermissionContent')}</AlertDescription>
      </Alert>
    );
  }

  return (
    <EmailVariablesProvider variables={mergeEmailVariables([])}>
      <PageBuilderEditorLayout
        header={
          <>
            <PageHeader
              title={detail?.name ?? id}
              description={kind === 'block' ? t('editor.blockContent') : t('editor.templateContent')}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <UnsavedChangesHint dirty={dirty} />
                  <SaveButtonGroup
                    onSave={() => void save()}
                    onSaveAndExit={() => void saveAndExit()}
                    saving={busy}
                    disabled={!canWrite}
                    saveLabel={t('editor.save')}
                    savingLabel={t('editor.saving')}
                    saveAndExitLabel={t('editor.saveAndExit')}
                  />
                </div>
              }
            />
            {canWrite ? null : (
              <Alert>
                <AlertDescription>{t('editor.readOnly')}</AlertDescription>
              </Alert>
            )}
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            {/* A live region that is there before it has anything to say, so
                the result of a save is announced and not only shown. */}
            <div role="status">
              {notice ? (
                <Alert role="none">
                  <AlertDescription>{notice}</AlertDescription>
                </Alert>
              ) : null}
            </div>
          </>
        }
        canvasBar={
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <Label htmlFor="frag-lang">{t('editor.language')}</Label>
              <Select
                id="frag-lang"
                value={language}
                aria-describedby={unwritten ? 'frag-lang-empty' : undefined}
                onChange={(e) => {
                  const next = e.target.value;
                  unsavedGuard.confirm(() => switchLanguage(next));
                }}
              >
                {/* Issue #3776 — every content language of a sales channel it can be used in,
                    named in the admin's language, as the e-mail editor names them. */}
                {languagesOf(detail, language).map((l) => (
                  <option key={l} value={l}>
                    {contentLanguageName(l, adminLanguage)}
                  </option>
                ))}
              </Select>
            </div>
            {unwritten ? (
              <p id="frag-lang-empty" className="pb-2 text-sm text-muted-foreground">
                {t('editor.languageEmptyHint', { language: contentLanguageName(language, adminLanguage) })}
              </p>
            ) : null}
          </div>
        }
        builderLabel={t('editor.content')}
        builder={
          <EmailEditorPane
            editorKey={`${kind}:${id}:${language}`}
            // Issue #3034 — what the canvas completes while it loads is no edit.
            onLoadNormalized={ignoreLoadCompletion}
            data={content}
            onChange={setContent}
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
                      salesChannelIds: [],
                      languages: detail?.languages?.length ? detail.languages : [language || 'en-US'],
                      activeLanguage: language || null,
                    });
                  },
                }
              : {})}
            onListTemplatesForApply={() => listEmailTemplatesForApply(null)}
            onResolveTemplateLayout={(templateId) => loadEmailTemplateCanvas(templateId, language || null)}
          />
        }
      />
      {unsavedGuard.dialog}
    </EmailVariablesProvider>
  );
}
