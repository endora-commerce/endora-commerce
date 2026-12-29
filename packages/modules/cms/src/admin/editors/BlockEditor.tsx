import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import { slugify, type CmsBlockDetail } from '@endora-commerce/contracts';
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
  active: boolean;
  description: string;
}

const blankForm: FormState = { name: '', code: '', active: true, description: '' };

/**
 * Derive a CMS block code from a free-text name (so `Łatwy blok` gives
 * `latwy-blok`). The result is a subset of the `cmsCodeRe` charset
 * (`[a-z0-9._-]`), so it always validates.
 *
 * `slugify` from `@endora-commerce/contracts`, **imported, never re-implemented** (issue
 * #245). This site's four-line chain was already correct — it and `PageEditor`
 * were the only two of eight that cut to length *before* stripping the trailing
 * separator — so nothing about its output moves; it is here because eight
 * copies of a correct chain are still eight places for the ninth to be wrong.
 * The 180-character cap is passed explicitly, as every caller's is.
 */
function codeFromName(input: string): string {
  return slugify(input, { maxLength: 180 });
}

function formFor(block: CmsBlockDetail | null): FormState {
  if (!block) return blankForm;
  return { name: block.name, code: block.code, active: block.active, description: block.description ?? '' };
}

function scopeFor(block: CmsBlockDetail | null): ScopePickerValue {
  return block ? { salesChannelIds: block.salesChannelIds, languages: block.languages } : { salesChannelIds: [], languages: [] };
}

function dataFor(block: CmsBlockDetail | null, language: string | null): Data | null {
  if (!block || !language) return null;
  const data = block.content.languages[language];
  if (data && typeof data === 'object') return data as Data;
  return { root: { props: {} }, content: [] };
}

/** The content-language strip's ids: its tabs name the canvas (`CanvasLanguagePanel`). */
const LANGUAGE_TABS_ID = 'cms-block-content-language';

export function BlockEditor(): ReactNode {
  const t = useTranslation('cms');
  // Issue #3201 — as the page editor (#3134): without `cms.write` the editor is read-only.
  const canWrite = useAuth().hasPermission('cms.write');
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const settingsPanel = usePageBuilderEditorSettingsPanel(isNew);
  const [held, setBlock] = useState<CmsBlockDetail | null>(null);
  // Issue #3829 — the record of this address, never the one shown before it.
  const block = !isNew && held?.id === id ? held : null;
  // Issue #1495 (DEC-17) — opened on a fresh copy: the notice, and focus on its name.
  const nameRef = useRef<HTMLInputElement>(null);
  const landedOnCopy = useDuplicatedLanding({
    ready: block !== null,
    reveal: settingsPanel.reveal,
    open: settingsPanel.open,
    nameRef,
  });
  const [form, setForm] = useState<FormState>(blankForm);
  // For a new block the code auto-derives from the name until the editor types
  // into the code field, at which point it stops auto-syncing.
  const [codeEdited, setCodeEdited] = useState(false);
  const [scope, setScope] = useState<ScopePickerValue>({ salesChannelIds: [], languages: [] });
  const drafts = useLanguageDrafts(scope.languages, (language) => dataFor(block, language));
  const { activeLanguage, setActiveLanguage, clear: clearDrafts } = drafts;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const read = useEditorRead(
    isNew || !id || block ? null : id,
    () => cmsClient.getBlock(id!),
    (loaded) => {
      setBlock(loaded);
      setForm(formFor(loaded));
      setScope(scopeFor(loaded));
      setActiveLanguage(loaded.languages[0] ?? null);
      clearDrafts();
    },
  );
  const ready = read.state === 'ready';

  useEffect(() => {
    if (!isNew) return;
    setBlock(null);
    setForm(blankForm);
    setScope({ salesChannelIds: [], languages: [] });
    setActiveLanguage(null);
    clearDrafts();
    setCodeEdited(false);
    setError(null);
  }, [isNew, id, setActiveLanguage, clearDrafts]);

  // Issue #1461 (CONTENT-02) — the draft against the last saved version.
  const dirty =
    ready &&
    (!isDraftEqual(form, formFor(block)) ||
      !isSameScope(scope, scopeFor(block)) ||
      drafts.dirty);

  const discard = (): void => {
    setForm(formFor(block));
    setScope(scopeFor(block));
    clearDrafts();
  };

  const save = async (): Promise<boolean> => {
    if (!canWrite || !ready) return false;
    if (scope.salesChannelIds.length === 0) {
      setError(t('blockEditor.errors.selectChannel'));
      settingsPanel.reveal();
      return false;
    }
    if (scope.languages.length === 0) {
      setError(t('blockEditor.errors.selectLanguage'));
      settingsPanel.reveal();
      return false;
    }

    setSaving(true);
    setError(null);
    try {
      let saved = isNew
        ? await cmsClient.createBlock({
            name: form.name,
            code: form.code,
            active: form.active,
            description: form.description || null,
            salesChannelIds: scope.salesChannelIds,
            languages: scope.languages,
          })
        : await cmsClient.patchBlock(block!.id, {
            name: form.name,
            code: form.code,
            active: form.active,
            description: form.description || null,
            salesChannelIds: scope.salesChannelIds,
            languages: scope.languages,
            version: block!.version,
          });
      const bodies = drafts.toSave();
      for (const { language, data } of bodies) {
        saved = await cmsClient.putBlockContent(saved.id, language, { data, version: saved.version });
      }
      setBlock(saved);
      drafts.dropSaved(bodies);
      if (isNew) navigate(`/cms/blocks/${saved.id}`, { replace: true });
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
    if (await save()) navigate('/cms/blocks');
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
            back={{ label: t('blocksList.title'), to: '/cms/blocks' }}
            title={isNew ? t('blockEditor.title.new') : (ready && form.name) || t('blockEditor.title.edit')}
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
              <AlertDescription>{t('blockEditor.readOnly')}</AlertDescription>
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
          <EditorSection as="h3" title={t('blockEditor.metadata')}>
            <FormField label={t('fields.name')}>
              <Input
                ref={nameRef}
                value={form.name}
                onChange={(event) => {
                  const name = event.target.value;
                  setForm((f) => ({
                    ...f,
                    name,
                    ...(isNew && !codeEdited ? { code: codeFromName(name) } : {}),
                  }));
                }}
              />
            </FormField>
            <FormField label={t('fields.code')}>
              <Input
                value={form.code}
                className="font-mono"
                onChange={(event) => {
                  setCodeEdited(true);
                  setForm((f) => ({ ...f, code: event.target.value.toLowerCase() }));
                }}
              />
            </FormField>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(event) => setForm({ ...form, active: event.target.checked })}
              />
              {t('fields.active')}
            </label>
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
              contentKey={`${block?.id ?? 'new'}:${activeLanguage ?? ''}`}
              // Feature 151 — the translation's audit subject, and the version whose
              // change (a save) retires its *Restore previous content*.
              resource={{ type: 'cms_block', id: block?.id ?? null }}
              savedVersion={block?.version ?? null}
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
export default BlockEditor;
