import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import type { CmsTemplateDetail } from '@endora-commerce/contracts';
import { Alert, AlertDescription, EditorSection, FormField, Input, PageHeader, SaveButtonGroup, Textarea } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ContentLanguageTabs, ScopePicker, UnsavedChangesHint, type ScopePickerValue } from '@endora-commerce/admin-kit/components';
import { isDraftEqual, useAuth } from '@endora-commerce/admin-kit/lib';
import { PageBuilderEditor } from '../components/PageBuilderEditor.js';
import { CanvasLanguagePanel } from '../components/CanvasLanguagePanel.js';
import {
  CanvasPlaceholder,
  emptyPageBuilderData,
  PageBuilderEditorLayout,
  useEditorRead,
  usePageBuilderEditorSettingsPanel,
} from '@endora-commerce/page-builder-admin';
import {
  listCmsTemplatesForApply,
  loadCmsTemplateCanvas,
  saveCanvasAsCmsTemplate,
} from '../components/cms-template-layout.js';
import { isSameScope, resolveScopedContentLanguage } from '../components/scope-utils.js';
import { useLanguageDrafts } from '../components/use-language-drafts.js';
import { cmsClient } from '../api/cms-client.js';
import { useDuplicatedLanding } from '../components/duplicate-record.js';
import { ignoreLoadCompletion } from './ignore-load-completion.js';

interface FormState {
  name: string;
  code: string;
  description: string;
}

const blankForm: FormState = { name: '', code: '', description: '' };

function formFor(template: CmsTemplateDetail | null): FormState {
  if (!template) return blankForm;
  return { name: template.name, code: template.code, description: template.description ?? '' };
}

function scopeFor(template: CmsTemplateDetail | null): ScopePickerValue {
  return template
    ? { salesChannelIds: template.salesChannelIds, languages: template.languages }
    : { salesChannelIds: [], languages: [] };
}

function dataFor(template: CmsTemplateDetail | null, language: string | null): Data | null {
  if (!template || !language) return null;
  const data = template.content.languages[language];
  if (data && typeof data === 'object') return data as Data;
  return { root: { props: {} }, content: [] };
}

/** The content-language strip's ids: its tabs name the canvas (`CanvasLanguagePanel`). */
const LANGUAGE_TABS_ID = 'cms-template-content-language';

export function TemplateEditor(): ReactNode {
  const t = useTranslation('cms');
  // Issue #3201 — as the page editor (#3134): without `cms.write` the editor is read-only.
  const canWrite = useAuth().hasPermission('cms.write');
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const settingsPanel = usePageBuilderEditorSettingsPanel(isNew);
  const [held, setTemplate] = useState<CmsTemplateDetail | null>(null);
  // Issue #3829 — the record of this address, never the one shown before it.
  const template = !isNew && held?.id === id ? held : null;
  // Issue #1495 (DEC-17) — opened on a fresh copy: the notice, and focus on its name.
  const nameRef = useRef<HTMLInputElement>(null);
  const landedOnCopy = useDuplicatedLanding({
    ready: template !== null,
    reveal: settingsPanel.reveal,
    open: settingsPanel.open,
    nameRef,
  });
  const [form, setForm] = useState<FormState>(blankForm);
  const [scope, setScope] = useState<ScopePickerValue>({ salesChannelIds: [], languages: [] });
  const drafts = useLanguageDrafts(scope.languages, (language) => dataFor(template, language));
  const { activeLanguage, setActiveLanguage, clear: clearDrafts } = drafts;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const read = useEditorRead(
    isNew || !id || template ? null : id,
    () => cmsClient.getTemplate(id!),
    (loaded) => {
      setTemplate(loaded);
      setForm(formFor(loaded));
      setScope(scopeFor(loaded));
      setActiveLanguage(loaded.languages[0] ?? null);
      clearDrafts();
    },
  );
  const ready = read.state === 'ready';

  useEffect(() => {
    if (!isNew) return;
    setTemplate(null);
    setForm(blankForm);
    setScope({ salesChannelIds: [], languages: [] });
    setActiveLanguage(null);
    clearDrafts();
    setError(null);
  }, [isNew, id, setActiveLanguage, clearDrafts]);

  // Issue #1461 (CONTENT-02) — the draft against the last saved version.
  const dirty =
    ready &&
    (!isDraftEqual(form, formFor(template)) ||
      !isSameScope(scope, scopeFor(template)) ||
      drafts.dirty);

  const discard = (): void => {
    setForm(formFor(template));
    setScope(scopeFor(template));
    clearDrafts();
  };

  const save = async (): Promise<boolean> => {
    if (!canWrite || !ready) return false;
    if (scope.salesChannelIds.length === 0) {
      setError(t('templateEditor.errors.selectChannel'));
      settingsPanel.reveal();
      return false;
    }
    if (scope.languages.length === 0) {
      setError(t('templateEditor.errors.selectLanguage'));
      settingsPanel.reveal();
      return false;
    }

    setSaving(true);
    setError(null);
    try {
      let saved = isNew
        ? await cmsClient.createTemplate({
            name: form.name,
            code: form.code,
            description: form.description || null,
            salesChannelIds: scope.salesChannelIds,
            languages: scope.languages,
          })
        : await cmsClient.patchTemplate(template!.id, {
            name: form.name,
            code: form.code,
            description: form.description || null,
            salesChannelIds: scope.salesChannelIds,
            languages: scope.languages,
            version: template!.version,
          });
      const bodies = drafts.toSave();
      for (const { language, data } of bodies) {
        saved = await cmsClient.putTemplateContent(saved.id, language, { data, version: saved.version });
      }
      setTemplate(saved);
      drafts.dropSaved(bodies);
      if (isNew) navigate(`/cms/templates/${saved.id}`, { replace: true });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // Name, slug, code and scope all live in the settings panel, and they
      // are what a refused save is nearly always about.
      settingsPanel.reveal();
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveAndExit = async (): Promise<void> => {
    if (await save()) navigate('/cms/templates');
  };

  // The tab the strip shows selected — the active language, else the scope's first.
  const canvasLanguage = resolveScopedContentLanguage(scope, activeLanguage);

  return (
    <PageBuilderEditorLayout
      settingsPanel={settingsPanel}
      dirty={canWrite && dirty}
      onSave={canWrite ? save : undefined}
      onDiscard={discard}
      header={
        <>
          <PageHeader
            back={{ label: t('templatesList.title'), to: '/cms/templates' }}
            title={isNew ? t('templateEditor.title.new') : (ready && form.name) || t('templateEditor.title.edit')}
            actions={
              <div className="flex items-center gap-2">
                {canWrite ? <UnsavedChangesHint dirty={dirty} /> : null}
                {canWrite ? (
                  <SaveButtonGroup
                    onSave={() => void save()}
                    onSaveAndExit={() => void saveAndExit()}
                    saving={saving}
                    disabled={!ready}
                    saveLabel={t('common.save')}
                    savingLabel={t('common.saving')}
                    saveAndExitLabel={t('common.saveAndExit')}
                  />
                ) : null}
              </div>
            }
          />
          {canWrite ? null : (
            <Alert>
              <AlertDescription>{t('templateEditor.readOnly')}</AlertDescription>
            </Alert>
          )}
          {error ?? read.error ? (
            <Alert variant="destructive">
              <AlertDescription>{error ?? read.error}</AlertDescription>
            </Alert>
          ) : null}
          {landedOnCopy ? (
            <Alert live="polite">
              <AlertDescription>{t('duplicate.created')}</AlertDescription>
            </Alert>
          ) : null}
        </>
      }
      settings={
        // A disabled fieldset locks every control inside it, the pickers' own buttons included.
        <fieldset disabled={!canWrite || !ready} className="contents">
          <EditorSection as="h3" title={t('templateEditor.metadata')}>
            <FormField label={t('fields.name')}>
              <Input ref={nameRef} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </FormField>
            <FormField label={t('fields.code')}>
              <Input value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} />
            </FormField>
            <FormField label={t('fields.description')}>
              <Textarea
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
              />
            </FormField>
          </EditorSection>
          <ScopePicker value={scope} onChange={setScope} titleAs="h3" />
        </fieldset>
      }
      canvasBar={
        ready ? (
          <ContentLanguageTabs
            languages={scope.languages}
            activeLanguage={activeLanguage}
            idBase={canvasLanguage === null ? undefined : LANGUAGE_TABS_ID}
            onChange={setActiveLanguage}
          />
        ) : null
      }
      builder={
        <CanvasLanguagePanel idBase={LANGUAGE_TABS_ID} language={canvasLanguage}>
          {ready ? (
            <PageBuilderEditor
              data={drafts.dataIn(activeLanguage)}
              onChange={drafts.onChange}
              readOnly={!canWrite}
              // Issue #2961 — what the canvas completes while it loads is no draft: the first edit carries it.
              onLoadNormalized={ignoreLoadCompletion}
              contentKey={`${template?.id ?? 'new'}:${activeLanguage ?? ''}`}
              // Feature 151 — the translation's audit subject, and the version whose
              // change (a save) retires its *Restore previous content*.
              resource={{ type: 'cms_template', id: template?.id ?? null }}
              savedVersion={template?.version ?? null}
              languages={scope.languages}
              activeLanguage={activeLanguage}
              onResolveLanguageContent={(language) =>
                structuredClone(drafts.dataIn(language) ?? emptyPageBuilderData())
              }
              onSaveAsTemplate={async (meta, canvasData) => {
                await saveCanvasAsCmsTemplate({
                  ...meta,
                  data: canvasData,
                  salesChannelIds: scope.salesChannelIds,
                  languages: scope.languages,
                  activeLanguage,
                });
              }}
              onListTemplatesForApply={listCmsTemplatesForApply}
              onResolveTemplateLayout={(templateId) =>
                loadCmsTemplateCanvas(templateId, activeLanguage)
              }
            />
          ) : (
            <CanvasPlaceholder read={read} />
          )}
        </CanvasLanguagePanel>
      }
    />
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default TemplateEditor;
