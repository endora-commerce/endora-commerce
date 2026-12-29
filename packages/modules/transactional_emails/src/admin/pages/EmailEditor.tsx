import { useCallback, useEffect, useState } from 'react';
import {
  UnsavedChangesHint,
  contentLanguageName,
  useConfirmDialog,
  useUnsavedChangesGuard,
} from '@endora-commerce/admin-kit/components';
import { useParams, useNavigate } from 'react-router-dom';
import { ChevronDown, Copy } from 'lucide-react';
import type { Data } from '@puckeditor/core';
import type {
  SalesChannelListResponse,
  TransactionalEmailDetail,
} from '@endora-commerce/contracts';
import { apiClient, isDraftEqual, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Label,
  PageHeader,
  SaveButtonGroup,
  Select,
} from '@endora-commerce/admin-kit/ui';
import { transactionalEmailsClient } from '../api/transactional-emails-client.js';
import { channelDisplayName, emailSourceLabels } from '../lib/labels.js';
import {
  EmailSubjectWithVariables,
  EmailVariablesProvider,
  mergeEmailVariables,
  saveCanvasAsEmailTemplate,
  listEmailTemplatesForApply,
  loadEmailTemplateCanvas,
} from '@endora-commerce/page-builder-admin/email';
import { ignoreLoadCompletion, PageBuilderEditorLayout } from '@endora-commerce/page-builder-admin';
import { EmailEditorPane } from '../components/EmailEditorPane.js';

/**
 * List sales channels (feature 091, P6).
 *
 * The request is built here rather than through `sales_channels`' own admin
 * API client: that client is another module's **code**, which is what the
 * cross-module ledger recorded, while `/api/v1/admin/sales-channels` and
 * `SalesChannelListResponse` are an HTTP path and a
 * `@endora-commerce/contracts` type that both sides already compile. That is
 * the exit P2 established and `admin-kit-surface.md` R6 records — one `GET`
 * out of that client's ten methods, and no dependency on the owner's code.
 */
function listActiveSalesChannels(): Promise<SalesChannelListResponse> {
  return apiClient.get<SalesChannelListResponse>('/api/v1/admin/sales-channels?activeOnly=true');
}

const emptyData: Data = { root: { props: {} }, content: [] };

/**
 * The languages the picker offers (issue #2457): the ones the API says the
 * e-mail may be edited in, and the one on screen should it not be among them —
 * a select must be able to show its own value.
 */
function editableLanguagesOf(detail: TransactionalEmailDetail | null, current: string): string[] {
  const offered = detail?.editableLanguages ?? [];
  return current && !offered.includes(current) ? [...offered, current] : offered;
}

/**
 * Whether the detail's text is the chosen language's own (issue #3779). The API answers a language
 * with no text with the text a send falls back to, and says so by naming the language that answered.
 */
function hasOwnText(detail: TransactionalEmailDetail): boolean {
  return detail.effective.language === detail.scope.language;
}

/**
 * What the subject and the canvas open with (issue #3779): the language's own text, or nothing —
 * never another language's text under this language's name. It is also what an edit is measured
 * against, so an empty language does not read as unsaved.
 */
function openingOf(detail: TransactionalEmailDetail): { subject: string; content: Data } {
  return hasOwnText(detail)
    ? { subject: detail.effective.subject, content: detail.effective.content as Data }
    : { subject: '', content: emptyData };
}

/**
 * The languages *Copy from* offers for a language with no text (issue #3779): those the e-mail has
 * text in at this scope, the one a send would fall back to first — the button's default.
 */
function copySourcesOf(detail: TransactionalEmailDetail | null): string[] {
  if (!detail || hasOwnText(detail)) return [];
  const others = detail.contentLanguages.filter((tag) => tag !== detail.scope.language);
  const fallback = detail.effective.language;
  return others.includes(fallback) ? [fallback, ...others.filter((tag) => tag !== fallback)] : others;
}

/**
 * The languages a template saved from this canvas starts in: the e-mail's own, and the one on
 * screen, under which the canvas is saved (issue #3776).
 */
function templateLanguagesOf(detail: TransactionalEmailDetail | null, current: string): string[] {
  const own = detail?.languages ?? [];
  const active = current || 'en-US';
  return own.includes(active) ? [...own] : [...own, active];
}

/**
 * The editor of one transactional e-mail, in the shell every Page Builder
 * editor shares — and the one shape of it with **no settings panel**.
 *
 * A CMS page or a blog post has fields that describe the entity (a name, a
 * slug, a scope), and those go into a panel that can be put away. This screen
 * has none of that kind. The sales channel and the language say **which
 * message** is on the canvas — the shop-wide default or one channel's override
 * — and editing the wrong one is the expensive mistake here; the subject is the
 * first line of the message and the one field a save is refused without. So all
 * three stay on the row above the canvas, always in sight, and what the shell
 * gives this screen is the rest: the full editor width and a canvas that starts
 * on the first screen instead of under three stacked cards.
 */
export function EmailEditor(): React.ReactElement {
  const t = useTranslation('transactional_emails');
  const { language: adminLanguage } = useTranslationContext();
  const { confirm, confirmDialog } = useConfirmDialog();
  const { code = '' } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('transactional_emails:write');

  const [channels, setChannels] = useState<Array<{ id: string; code: string; name: Record<string, string> }>>([]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [language, setLanguage] = useState<string>('');
  const [detail, setDetail] = useState<TransactionalEmailDetail | null>(null);
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState<Data>(emptyData);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [subjectMissing, setSubjectMissing] = useState(false);
  // Issue #3779 — the canvas takes its document when it mounts, so a copy onto it remounts it.
  const [canvasGeneration, setCanvasGeneration] = useState(0);

  useEffect(() => {
    let live = true;
    void listActiveSalesChannels().then((res) => {
      if (live) setChannels(res.items.map((c) => ({ id: c.id, code: c.code, name: c.name })));
    });
    return () => {
      live = false;
    };
  }, []);

  const load = useCallback(
    async (lang?: string) => {
      setError(null);
      try {
        const d = await transactionalEmailsClient.get(code, channelId, lang || undefined);
        setDetail(d);
        setLanguage(d.scope.language);
        const opening = openingOf(d);
        setSubject(opening.subject);
        setContent(opening.content);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [code, channelId],
  );

  useEffect(() => {
    void load(language || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, channelId]);

  const save = async (): Promise<boolean> => {
    setNotice(null);
    // The API refuses an empty subject with a generic validation error. Say
    // which field, and put the cursor in it, before the request is made.
    if (subject.trim().length === 0) {
      setError(t('editor.subjectRequired'));
      setSubjectMissing(true);
      document.getElementById('te-subject')?.focus();
      return false;
    }
    setSubjectMissing(false);
    setBusy(true);
    setError(null);
    try {
      await transactionalEmailsClient.saveContent(code, channelId, language, { subject, content });
      setNotice(t('editor.saved'));
      await load(language);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveAndExit = async (): Promise<void> => {
    if (await save()) navigate('/transactional-emails');
  };

  // Issue #1461 (CONTENT-02) — the subject and canvas against what was loaded.
  // Switching the channel or the language reloads both, so those switches ask
  // first too, not only a link out of the editor.
  const opening = detail ? openingOf(detail) : null;
  const dirty = opening !== null && (subject !== opening.subject || !isDraftEqual(content, opening.content));
  const unsavedGuard = useUnsavedChangesGuard({
    dirty,
    onSave: canWrite ? save : undefined,
    onDiscard: () => {
      if (!opening) return;
      setSubject(opening.subject);
      setContent(opening.content);
    },
  });

  // Issue #3779 — a language with no text of its own opens empty, says so, and takes another
  // language's subject and body only when the operator asks. Nothing is stored until they save.
  const unwritten = detail !== null && !hasOwnText(detail);
  const copySources = copySourcesOf(detail);
  const copyFrom = async (source: string): Promise<void> => {
    setError(null);
    setNotice(null);
    try {
      const from = await transactionalEmailsClient.get(code, channelId, source);
      setSubject(from.effective.subject);
      setContent(from.effective.content as Data);
      setCanvasGeneration((n) => n + 1);
      setNotice(
        t('editor.copied', {
          source: contentLanguageName(from.effective.language, adminLanguage),
          target: contentLanguageName(language, adminLanguage),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const requestCopy = (source: string): void => unsavedGuard.confirm(() => void copyFrom(source));

  const reset = async (): Promise<void> => {
    const ok = await confirm({ message: t('editor.resetConfirm'), confirmLabel: t('editor.reset'), destructive: true });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await transactionalEmailsClient.resetContent(code, channelId, language);
      setNotice(t('editor.resetDone'));
      await load(language);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!hasPermission('transactional_emails:read')) {
    return (
      <Alert>
        <AlertDescription>{t('editor.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  return (
    <EmailVariablesProvider variables={mergeEmailVariables(detail?.variables)}>
      <PageBuilderEditorLayout
        header={
          <>
            <PageHeader
              title={detail?.name ?? code}
              description={detail ? emailSourceLabels.label(t, detail.effective.source) : undefined}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <UnsavedChangesHint dirty={dirty} />
                  <Button variant="outline" onClick={() => void reset()} disabled={!canWrite || busy}>
                    {t('editor.reset')}
                  </Button>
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
              <Alert id="te-error" variant="destructive">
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
          // One row in reading order: which message, in which language, and
          // its first line. It wraps rather than shrinks the subject.
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <Label htmlFor="te-scope">{t('editor.scope')}</Label>
              <Select
                id="te-scope"
                value={channelId ?? ''}
                onChange={(e) => {
                  const next = e.target.value === '' ? null : e.target.value;
                  unsavedGuard.confirm(() => setChannelId(next));
                }}
              >
                <option value="">{t('scope.global')}</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {channelDisplayName(c, adminLanguage)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="te-lang">{t('editor.language')}</Label>
              <Select
                id="te-lang"
                value={language}
                aria-describedby={unwritten ? 'te-lang-empty' : undefined}
                onChange={(e) => {
                  const next = e.target.value;
                  unsavedGuard.confirm(() => {
                    setLanguage(next);
                    void load(next);
                  });
                }}
              >
                {/* Issue #2457 — every content language of a sales channel whose
                    language is enabled, named in the admin's language. */}
                {editableLanguagesOf(detail, language).map((l) => (
                  <option key={l} value={l}>
                    {contentLanguageName(l, adminLanguage)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-[18rem] flex-1 space-y-1">
              <Label htmlFor="te-subject">{t('editor.subject')}</Label>
              <EmailSubjectWithVariables
                id="te-subject"
                value={subject}
                onChange={(next) => {
                  setSubject(next);
                  if (subjectMissing && next.trim().length > 0) {
                    setSubjectMissing(false);
                    setError(null);
                  }
                }}
                disabled={!canWrite}
                invalid={subjectMissing}
                describedBy="te-error"
              />
            </div>
            {unwritten ? (
              <div className="flex basis-full flex-wrap items-center gap-3">
                {/* The block editor's words for the same state (#3776). */}
                <p id="te-lang-empty" className="text-sm text-muted-foreground">
                  {t('editor.languageEmptyHint', { language: contentLanguageName(language, adminLanguage) })}
                </p>
                {canWrite && copySources[0] ? (
                  <div className="flex items-center gap-1">
                    <Button type="button" variant="outline" size="sm" onClick={() => requestCopy(copySources[0]!)}>
                      <Copy aria-hidden="true" />
                      {t('editor.copyFrom', { language: contentLanguageName(copySources[0], adminLanguage) })}
                    </Button>
                    {copySources.length > 1 ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" variant="outline" size="sm" aria-label={t('editor.copyFromOther')}>
                            <ChevronDown aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          {copySources.slice(1).map((source) => (
                            <DropdownMenuItem key={source} onSelect={() => requestCopy(source)}>
                              {t('editor.copyFrom', { language: contentLanguageName(source, adminLanguage) })}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        }
        builderLabel={t('editor.content')}
        builder={
          <EmailEditorPane
            // Issue #3779 — keyed by the scope of the document loaded, not the one picked: the
            // canvas reads its document when it mounts, and the picker changes before the new
            // language's document has arrived.
            editorKey={`${code}:${detail?.scope.salesChannelId ?? 'global'}:${detail?.scope.language ?? ''}:${canvasGeneration}`}
            // Issue #3034 — what the canvas completes while it loads is no edit.
            onLoadNormalized={ignoreLoadCompletion}
            data={content}
            onChange={setContent}
            readOnly={!canWrite}
            salesChannelId={channelId}
            previewLanguage={language || null}
            fallbackLanguage={detail?.languages[0] ?? null}
            onSaveAsTemplate={async (meta, canvasData) => {
              await saveCanvasAsEmailTemplate({
                ...meta,
                data: canvasData,
                salesChannelIds: channelId ? [channelId] : [],
                // Issue #3776 — named with the language being saved, which the e-mail may be
                // written in but the template's channel need not offer.
                languages: templateLanguagesOf(detail, language),
                activeLanguage: language || null,
              });
            }}
            onListTemplatesForApply={() => listEmailTemplatesForApply(channelId)}
            onResolveTemplateLayout={(templateId) => loadEmailTemplateCanvas(templateId, language || null)}
          />
        }
      />
      {confirmDialog}
      {unsavedGuard.dialog}
    </EmailVariablesProvider>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default EmailEditor;
