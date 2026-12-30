import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Building2, Plus, ThumbsDown, UsersRound } from 'lucide-react';
import { LANGUAGE_FALLBACK, PROJECT_DICTIONARY_NAME_MAX, type ProjectRole } from '@endora-commerce/contracts';
import { Alert, AlertDescription, Badge, Button, Checkbox, EmptyState } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ListToolbar,
  LocalizedTextFields,
  ModalDialog,
  ResponsiveTable,
  RowActionMenu,
  RowActionMenuItem,
  RowActionMenuSeparator,
  contentLanguageName,
  localizedTextToSave,
  useTranslationLanguageOffer,
  type ContentLanguageOffer,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { projectsApi, type ProjectDictionaryKind } from '../api.js';
import { errorMessage } from '../lib/labels.js';
import { ProjectConfigurationTabs } from './ProjectConfigurationTabs.js';

/** A Project Role, a loss reason or an Organization role — one shape (`contracts/src/projects.ts`). */
type Entry = ProjectRole;

/** The i18n key prefix of each dictionary's own sentences. */
const PREFIX: Record<ProjectDictionaryKind, 'roles' | 'lossReasons' | 'organizationRoles'> = {
  roles: 'roles',
  'loss-reasons': 'lossReasons',
  'organization-roles': 'organizationRoles',
};

/**
 * A page description only where it states a rule the screen does not show:
 * a project role grants no permission, and neither does an Organization role
 * (`specs/223-project-value-and-parties/` FR-031). The loss reasons need none
 * (UX audit WORK-11).
 */
const DESCRIPTION: Record<ProjectDictionaryKind, 'roles.description' | 'organizationRoles.description' | null> = {
  roles: 'roles.description',
  'loss-reasons': null,
  'organization-roles': 'organizationRoles.description',
};

/**
 * What the empty list is for and what changes once an entry exists, where the
 * title alone does not say it (`specs/223-project-value-and-parties/`
 * `contracts/admin-surfaces.md` §2): the Organization roles start empty (FR-027).
 */
const EMPTY_DESCRIPTION: Record<ProjectDictionaryKind, 'organizationRoles.empty.description' | null> = {
  roles: null,
  'loss-reasons': null,
  'organization-roles': 'organizationRoles.empty.description',
};

/** The decorative icon of each dictionary's empty state. */
const EMPTY_ICON: Record<ProjectDictionaryKind, ReactNode> = {
  roles: <UsersRound size={20} />,
  'loss-reasons': <ThumbsDown size={20} />,
  'organization-roles': <Building2 size={20} />,
};

/** Each dictionary's list, read whole. */
const LIST: Record<ProjectDictionaryKind, (options: { active: boolean }) => Promise<Entry[]>> = {
  roles: (options) => projectsApi.listRoles(options),
  'loss-reasons': (options) => projectsApi.listLossReasons(options),
  'organization-roles': (options) => projectsApi.listOrganizationRoles(options),
};

/**
 * The languages a row is named in: every enabled translation language (the
 * Languages screen), plus any language the row already stores, with the
 * fallback language first — its name is the row's default name, so it is the
 * one required (owner ruling of 2026-12-15 on #2583).
 */
function fallbackFirst(offer: ContentLanguageOffer): ContentLanguageOffer {
  return {
    ...offer,
    editable: [LANGUAGE_FALLBACK, ...offer.editable.filter((language) => language !== LANGUAGE_FALLBACK)],
  };
}

export interface DictionaryScreenProps {
  kind: ProjectDictionaryKind;
}

/**
 * The screen of one configuration dictionary of `projects` — Project Roles,
 * loss reasons or Organization roles (`specs/163-projects-and-tasks/`, User Story 4;
 * `contracts/admin-surfaces.md` §2, "Dictionary screens").
 *
 * Every row with its name in each enabled translation language; built-in rows
 * marked. Rows are added and renamed in a dialog with one field per enabled
 * translation language and per language the row already stores (issue #2583)
 * — the fallback language's name is required and is the row's default name —
 * archived and restored from the row's menu, and deleted behind a
 * confirmation. A built-in row's delete is shown disabled with the reason, so
 * the rule is visible rather than a missing entry. Archived rows are listed on
 * request. Every refusal is shown in the server's words where it was asked.
 *
 * The kit's `ListPage` since issue #1749; a dictionary is answered whole, so
 * there is no pager.
 */
export function DictionaryScreen({ kind }: DictionaryScreenProps): ReactNode {
  const t = useTranslation('projects');
  const { language: adminLanguage } = useTranslationContext();
  const prefix = PREFIX[kind];
  // A column per enabled translation language, once they are known (issue #2583).
  const languages = fallbackFirst(useTranslationLanguageOffer([])).editable;
  const [showArchived, setShowArchived] = useState(false);
  const [rows, setRows] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** `null` closed; `'new'` adding; an entry renaming it. */
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Entry | null>(null);
  const sequence = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const options = { active: !showArchived };
      const entries = await LIST[kind](options);
      if (current !== sequence.current) return;
      setRows(entries);
      setLoaded(true);
    } catch (failure) {
      if (current === sequence.current) {
        setLoaded(false);
        setError(errorMessage(failure, t(`${prefix}.loadError`)));
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [kind, prefix, showArchived, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const setArchived = async (entry: Entry, archived: boolean): Promise<void> => {
    setActionError(null);
    try {
      await (archived
        ? projectsApi.archiveDictionaryEntry(kind, entry.id)
        : projectsApi.restoreDictionaryEntry(kind, entry.id));
      await load();
    } catch (failure) {
      setActionError(errorMessage(failure, t('dictionary.actionError')));
    }
  };

  const columns: ResponsiveColumn<Entry>[] = [
    ...languages.map(
      (language, index): ResponsiveColumn<Entry> => ({
        id: `name-${language}`,
        header: t('dictionary.col.name', { language: contentLanguageName(language, adminLanguage) }),
        primary: index === 0,
        render: (entry) =>
          index === 0 ? (
            <span className="font-medium [overflow-wrap:anywhere]">{entry.name[language] ?? entry.defaultName}</span>
          ) : (
            <span className="[overflow-wrap:anywhere]">{entry.name[language] ?? '—'}</span>
          ),
      }),
    ),
    {
      id: 'status',
      header: t('dictionary.col.status'),
      render: (entry) => (
        <span className="flex flex-wrap gap-1">
          {entry.isSystem ? <Badge variant="outline">{t(`${prefix}.builtIn`)}</Badge> : null}
          {entry.archivedAt ? <Badge variant="secondary">{t(`${prefix}.archived`)}</Badge> : null}
        </span>
      ),
    },
  ];

  const add = (
    <Button className="min-h-11 sm:min-h-9" onClick={(): void => setEditing('new')}>
      <Plus aria-hidden="true" />
      {t(`${prefix}.add`)}
    </Button>
  );

  // While the dictionary is empty the empty state's Add is the view's one
  // primary, so the header's goes away (Von Restorff, issue #1562).
  const empty = loaded && rows.length === 0;

  const listLoad: ListPageLoad = error ? { kind: 'error', message: error } : loaded ? { kind: 'ready' } : { kind: 'loading' };

  return (
    <>
      <ListPage
        title={t(`${prefix}.title`)}
        description={DESCRIPTION[kind] ? t(DESCRIPTION[kind]) : undefined}
        actions={empty ? undefined : add}
        tabs={<ProjectConfigurationTabs />}
        toolbar={
          <ListToolbar
            className="min-w-0 flex-1"
            label={t('dictionary.toolbar')}
            filters={
              <div className="space-y-1">
                <label htmlFor={`${kind}-archived`} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                  <Checkbox
                    id={`${kind}-archived`}
                    checked={showArchived}
                    onChange={(event): void => setShowArchived(event.target.checked)}
                  />
                  {t(`${prefix}.showArchived`)}
                </label>
                <p className="text-xs text-muted-foreground">{t(`${prefix}.archivedNote`)}</p>
              </div>
            }
          />
        }
        count={t('dictionary.count', { count: rows.length })}
        notice={
          actionError ? (
            <Alert variant="destructive">
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          ) : null
        }
        load={listLoad}
        busy={loading && loaded}
        onRetry={(): void => void load()}
      >
        <ResponsiveTable
          data={rows}
          columns={columns}
          keyExtractor={(entry): string => entry.id}
          renderActions={(entry): ReactNode => (
            <RowActionMenu label={t('dictionary.actionsFor', { name: entry.label })}>
              <RowActionMenuItem onSelect={(): void => setEditing(entry)}>{t('dictionary.rename')}</RowActionMenuItem>
              {entry.archivedAt ? (
                <RowActionMenuItem onSelect={(): void => void setArchived(entry, false)}>
                  {t('dictionary.restore')}
                </RowActionMenuItem>
              ) : (
                <RowActionMenuItem onSelect={(): void => void setArchived(entry, true)}>
                  {t('dictionary.archive')}
                </RowActionMenuItem>
              )}
              <RowActionMenuSeparator />
              <RowActionMenuItem
                destructive
                disabled={entry.isSystem}
                title={entry.isSystem ? t('dictionary.deleteBuiltIn') : undefined}
                onSelect={(): void => setDeleting(entry)}
              >
                {t('dictionary.delete')}
              </RowActionMenuItem>
            </RowActionMenu>
          )}
          emptyState={
            <EmptyState
              icon={EMPTY_ICON[kind]}
              title={t(`${prefix}.empty.title`)}
              description={EMPTY_DESCRIPTION[kind] ? t(EMPTY_DESCRIPTION[kind]) : undefined}
              action={add}
            />
          }
        />
      </ListPage>

      {editing ? (
        <EntryDialog
          kind={kind}
          entry={editing === 'new' ? null : editing}
          title={editing === 'new' ? t(`${prefix}.addTitle`) : t('dictionary.renameTitle', { name: editing.label })}
          onClose={(): void => setEditing(null)}
          onSaved={(): void => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      {deleting ? (
        <DeleteEntryDialog
          kind={kind}
          entry={deleting}
          onClose={(): void => setDeleting(null)}
          onDeleted={(): void => {
            setDeleting(null);
            void load();
          }}
        />
      ) : null}
    </>
  );
}

interface EntryDialogProps {
  kind: ProjectDictionaryKind;
  /** `null` adds a row. */
  entry: Entry | null;
  title: string;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Adding or renaming a row: one name per enabled translation language, the
 * fallback language's required. The form holds the whole stored map and sends
 * it back with its changes, so a name in a language switched off since is
 * shown, editable, and kept on save; a cleared one is left out.
 */
function EntryDialog({ kind, entry, title, onClose, onSaved }: EntryDialogProps): ReactNode {
  const t = useTranslation('projects');
  const tCore = useTranslation('core');
  const formId = useId();
  const [names, setNames] = useState<Record<string, string>>(() => ({ ...(entry?.name ?? {}) }));
  const offer = fallbackFirst(useTranslationLanguageOffer(Object.keys(entry?.name ?? {})));
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const name = localizedTextToSave(
      Object.fromEntries(Object.entries(names).map(([language, value]) => [language, value.trim()])),
    );
    const defaultName = name[LANGUAGE_FALLBACK];
    if (!defaultName) {
      setMissing(true);
      return;
    }
    setMissing(false);
    setBusy(true);
    setError(null);
    try {
      await (entry
        ? projectsApi.updateDictionaryEntry(kind, entry.id, { defaultName, name })
        : projectsApi.createDictionaryEntry(kind, { defaultName, name }));
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure, t('dictionary.saveError')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={title}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onClose}>
            {tCore('common.action.cancel')}
          </Button>
          <Button type="submit" form={formId} className="min-h-11 sm:min-h-9" disabled={busy} aria-busy={busy}>
            {t('dictionary.save')}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" noValidate onSubmit={(event): void => void submit(event)}>
        <LocalizedTextFields
          idBase={`${formId}-name`}
          source="translationLanguages"
          offer={offer}
          values={names}
          maxLength={PROJECT_DICTIONARY_NAME_MAX}
          requireFirst
          // The fallback language's field comes first, and is the one required.
          error={missing ? t('dictionary.field.required') : null}
          hint={t('dictionary.field.fallbackHint')}
          fieldLabel={(language): string => t('dictionary.field.name', { language })}
          onChange={(language, value): void => {
            setNames((current) => ({ ...current, [language]: value }));
            if (missing) setMissing(false);
          }}
        />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </form>
    </ModalDialog>
  );
}

interface DeleteEntryDialogProps {
  kind: ProjectDictionaryKind;
  entry: Entry;
  onClose: () => void;
  onDeleted: () => void;
}

/** Deleting an operator row, behind a confirmation; a refusal stays in the dialog. */
function DeleteEntryDialog({ kind, entry, onClose, onDeleted }: DeleteEntryDialogProps): ReactNode {
  const t = useTranslation('projects');
  const tCore = useTranslation('core');
  const bodyId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await projectsApi.deleteDictionaryEntry(kind, entry.id);
      onDeleted();
    } catch (failure) {
      setError(errorMessage(failure, t('dictionary.actionError')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('dictionary.deleteTitle', { name: entry.label })}
      busy={busy}
      onClose={onClose}
      aria-describedby={bodyId}
      footer={
        <>
          <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onClose}>
            {tCore('common.action.cancel')}
          </Button>
          <Button
            variant="destructive"
            className="min-h-11 sm:min-h-9"
            disabled={busy}
            aria-busy={busy}
            onClick={(): void => void confirm()}
          >
            {t('dictionary.delete')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p id={bodyId} className="text-sm">
          {t('dictionary.deleteBody')}
        </p>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </ModalDialog>
  );
}
