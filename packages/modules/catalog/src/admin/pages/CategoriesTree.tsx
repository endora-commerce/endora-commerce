import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Pencil, Trash2, Eye, EyeOff, FileText, ImageIcon, ImageOff, X } from 'lucide-react';
import {
  ApiError,
  SaveSessionProvider,
  apiClient,
  cn,
  toAbsoluteAssetUrl,
  useAdminName,
  useAuth,
  useDerivedKey,
  useSaveSession,
  type ParticipantIssues,
  type SaveOutcome,
  type SavePart,
} from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardHeader, CardTitle, EditorSection, InlineStatus, Input, Label, PageHeader, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { AssetPicker, CustomFieldValuesPanel, ImmediateBadge, RowActionMenu, RowActionMenuItem, RowActionMenuSeparator, SaveSessionSummary, customFieldErrorsOf, buildCategoryTree, flattenCategoryTree, LocalizedTextFields, offerContentLanguages, useChannelLanguages, useConfirmDialog, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import type { CategoryTreePickerCategory, ChannelLanguagesState } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';
import type { EditorSaveSessionHandle } from '@endora-commerce/contracts';
import { CategoryUrlKeysSection } from '../components/CategoryUrlKeysSection.js';
import {
  GLOBAL_URL_KEY_SCOPE,
  categoryWriteBody,
  redirectShadowsOf,
  urlKeyFieldErrors,
  type RedirectShadow,
  type StagedUrlKeys,
} from '../lib/category-url-keys.js';
import { contentLanguageFallback } from '../components/ContentLanguageNotes.js';

interface AdminCategory {
  id: string;
  parentCategoryId: string | null;
  name: Record<string, string>;
  slug: string;
  sortOrder: number;
  mainImageAssetId?: string | null;
  /** Feature 068 — false hides the category (and its branch) from the storefront. */
  isActive: boolean;
  /** Feature 055 — the category's custom-field bag (feature 175 edits it here). */
  customFieldValues?: Record<string, unknown>;
}

/**
 * Feature 175 (FR-016, FR-039) — the embedded custom-field panel's state in the
 * create and edit forms: its bag, sent with the form's own request, and the
 * refusals a `422 CUSTOM_FIELD_VALUE_INVALID` named. `null` when the operator
 * lacks `custom_fields:read`: no panel, and the request carries no values.
 */
interface CustomFieldsSlot {
  errors: Record<string, string>;
}

/** The panel's starting bag on a create: a new category has none. */
const EMPTY_VALUES: Record<string, unknown> = {};

/**
 * Feature 180, WP-6 — the open edit form's fields. Held by the tree, not the form, so the
 * category editor's one Save can count them and its guard can ask about them from a row the
 * form is not part of (another category's **Edit**). `customFieldValues` is `undefined` until
 * the operator edits a custom field, so a save that touched none sends no bag (feature 175).
 */
interface EditDraft {
  slug: string;
  /** The name per content language, keyed like the stored name (#1507). */
  names: Record<string, string>;
  parentId: string;
  customFieldValues?: Record<string, unknown>;
  /**
   * Feature 214 — the staged Channel and Channel × language key edits of the URL-key section, by
   * scope id; sent as `channelUrlKeys` with the same `PATCH`.
   */
  urlKeys: StagedUrlKeys;
}

const NO_STAGED_KEYS: StagedUrlKeys = {};

function draftOf(category: AdminCategory): EditDraft {
  return {
    slug: category.slug,
    names: { ...category.name },
    parentId: category.parentCategoryId ?? '',
    urlKeys: NO_STAGED_KEYS,
  };
}

/** The host part's unsaved changes: one per changed field, custom field and staged URL key. */
function hostChangeCount(draft: EditDraft, category: AdminCategory): number {
  const stored = draftOf(category);
  let count = 0;
  if (draft.slug !== stored.slug) count += 1;
  for (const language of new Set([...Object.keys(stored.names), ...Object.keys(draft.names)])) {
    if ((draft.names[language] ?? '') !== (stored.names[language] ?? '')) count += 1;
  }
  if (draft.parentId !== stored.parentId) count += 1;
  count += Object.keys(draft.urlKeys).length;
  if (draft.customFieldValues !== undefined) {
    const before = category.customFieldValues ?? {};
    for (const [key, value] of Object.entries(draft.customFieldValues)) {
      if (JSON.stringify(value ?? null) !== JSON.stringify(before[key] ?? null)) count += 1;
    }
  }
  return count;
}

/**
 * The `name` a save sends: every stored language as stored — a read-only one included, so the
 * write never drops a translation no channel offers (#1507) — and each edited one as typed. A
 * language the category never had is sent only once it has been given a name.
 */
function namePayload(stored: Record<string, string>, edited: Record<string, string>): Record<string, string> {
  const name = { ...stored };
  for (const [language, value] of Object.entries(edited)) {
    if (value !== '' || language in stored) name[language] = value;
  }
  return name;
}

/**
 * A summary worth showing: a refusal or failure that names a participant, or a partial save.
 * A refusal of the category write alone is said by the screen's own error, as before.
 */
function showSummary(outcome: SaveOutcome | null): boolean {
  if (outcome === null || outcome.result === 'saved') return false;
  return (
    outcome.result === 'partial' ||
    outcome.parts.some((part) => part.id !== 'host' && part.result !== 'saved' && part.result !== 'not-attempted')
  );
}

/**
 * The props the tree counts `category.content.editor` contributors with.
 *
 * The tree mounts no editor — the content screen does — so it has no document
 * to hand over; it asks only whether anybody would contribute one (Z15). A
 * module-level constant, so the zone's memo holds across renders.
 */
const CONTENT_EDITOR_PROBE = {
  categoryId: '',
  language: '',
  data: null,
  onChange: (): void => {},
} as const;

/**
 * Feature 180, WP-6 (`specs/180-one-save-zone-editors/contracts/other-editors-save-ui.md` §1) —
 * the category editor's Save covers its zone panels through a save session, one per open
 * category: opening another category (through the guard) starts an empty session.
 */
export function CategoriesTree(): ReactNode {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <SaveSessionProvider resetKey={editing ?? ''} hostModule="catalog">
      <CategoriesTreeScreen editing={editing} setEditing={setEditing} />
    </SaveSessionProvider>
  );
}

/** The create form's parent when it creates a root category. */
const ROOT_PARENT = '__root__';

/** The asset file route the Assets Library serves; `toAbsoluteAssetUrl` points it at the API. */
function assetFileUrl(assetId: string): string {
  return toAbsoluteAssetUrl(`/assets/file/${encodeURIComponent(assetId)}`);
}

/**
 * Issue #1507 (UX audit CAT-05, owner decision DEC-10) — a master-detail screen: the tree on
 * the left, one panel on the right holding either the open category's editor or the create
 * form. A row carries three controls — the name (opens the editor), a ghost "+" (a new
 * subcategory) and one actions menu — instead of five buttons and a red Delete beside the
 * frequent ones (Hick, Fitts). Every switch of the panel goes through the kit's unsaved-changes
 * guard (#1606); Cancel stays the explicit discard it has always been.
 */
function CategoriesTreeScreen({
  editing,
  setEditing,
}: {
  editing: string | null;
  setEditing: (id: string | null) => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const tc = useTranslation('core');
  const { confirm, confirmDialog } = useConfirmDialog();
  // Whether a row offers **Content**: only while something contributes an
  // editor to the content screen. Without one the screen can show nothing but
  // the sentence saying so, and a link to that is a dead end.
  const hasContentEditor = useAdminZone('category.content.editor', CONTENT_EDITOR_PROBE).length > 0;
  const { tPlural } = useTranslationContext();
  // #2597 — a category's name in the admin language, any enabled one.
  const adminName = useAdminName();
  const label = (name: Record<string, string>, slug: string): string => adminName(name, slug);
  // #1507 — the languages a name is written in: the sales channels' together (ruling Q3).
  const channelLanguages = useChannelLanguages();
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Issue #1499 (UX audit SALES-17, DEC-12 a) — a create, save, (de)activation
  // or delete is said in the page header, in a region mounted before it has
  // text, not as a success banner above the tree: the form or the row that did
  // it is gone (or changed) by then, and the header stays.
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  const [createUnderId, setCreateUnderId] = useState<string | null>(null);
  // Whether the open create form holds anything a switch would lose.
  const [createDirty, setCreateDirty] = useState(false);
  const { hasPermission } = useAuth();
  const canSeeCustomFields = hasPermission('custom_fields:read');
  // Without `catalog:write`, which every category write asks for, the screen is read-only
  // (feature 214, FR-022; issue #2800).
  const canWrite = hasPermission('catalog:write');
  // Feature 214 (FR-021) — the last write's refused keys, by scope id (`urlKeyFieldErrors`).
  const [urlKeyErrors, setUrlKeyErrors] = useState<Record<string, string>>({});
  // Feature 214 — bumped after each category write, so the URL-key section reads its keys again.
  const [urlKeysRevision, setUrlKeysRevision] = useState(0);
  // Feature 175 — the refusals of the last create / edit attempt, by field key.
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const panelId = useId();
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);
  // The control that opened the panel; focus goes back to it when the panel closes.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // `?focus=<id>` — where a global-search Category result lands
  // (`specs/150-admin-global-search/` research R-15). The tree has no collapsed
  // state, so the category's ancestors are always shown; the row is marked
  // `aria-current`, scrolled into view and focused **once**, after the list
  // has loaded. An id the tree does not hold is ignored.
  const [searchParams] = useSearchParams();
  const focusId = searchParams.get('focus');
  const focusedOnce = useRef<string | null>(null);
  const focusRow = useCallback(
    (row: HTMLTableRowElement | null): void => {
      if (row === null || focusId === null || focusedOnce.current === focusId) return;
      focusedOnce.current = focusId;
      row.scrollIntoView({ block: 'center' });
      row.focus({ preventScroll: true });
    },
    [focusId],
  );

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{ data: AdminCategory[] }>(
        '/api/v1/admin/catalog/categories',
      );
      setCategories(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.load'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const tree = useMemo(() => buildCategoryTree(categories), [categories]);
  // Tree nodes carry the picker's minimal category shape, which drops the
  // admin-only fields (e.g. mainImageAssetId). Look the full record up by id.
  const categoryById = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );

  /**
   * Ruling OQ-4a (`contracts/admin-api.md` §3) — sends a category write; a `409
   * CATEGORY_URL_KEY_SHADOWS_REDIRECT` asks the operator first, in the kit's confirmation, naming
   * each address and whether its URL redirects rule applies always or only when no page is found.
   * Confirmed, the same request goes again with those keys in `confirmRedirectShadows`; cancelled,
   * nothing is written and this answers `false`. Any other refusal is thrown as it came.
   */
  const sendConfirmingShadows = useCallback(
    async (send: (confirmed: readonly string[]) => Promise<unknown>): Promise<boolean> => {
      let confirmed: string[] = [];
      for (;;) {
        try {
          await send(confirmed);
          return true;
        } catch (err) {
          const shadows = redirectShadowsOf(err);
          // A refusal naming only keys already confirmed is not asked twice.
          if (shadows === null || shadows.every((shadow) => confirmed.includes(shadow.key))) throw err;
          const yes = await confirm({
            title: t('categories.urlKeys.shadows.title'),
            message: <RedirectShadowList shadows={shadows} />,
            confirmLabel: t('categories.urlKeys.shadows.confirm'),
            cancelLabel: t('categories.urlKeys.shadows.cancel'),
          });
          if (!yes) return false;
          confirmed = [...new Set([...confirmed, ...shadows.map((shadow) => shadow.key)])];
        }
      }
    },
    [confirm, t],
  );

  const handleCreate = useCallback(
    async (input: {
      parentCategoryId: string | null;
      slug: string;
      names: Record<string, string>;
      customFieldValues?: Record<string, unknown>;
    }): Promise<void> => {
      setCustomFieldErrors({});
      setUrlKeyErrors({});
      clearStatus();
      setError(null);
      try {
        const name = Object.fromEntries(Object.entries(input.names).filter(([, value]) => value !== ''));
        // Feature 214 — the create form keeps the Global key only (architect ruling, 2026-12-20):
        // per-channel keys are edited once the category exists, so no `channelUrlKeys` here.
        const created = await sendConfirmingShadows((confirmRedirectShadows) =>
          apiClient.post<{ data: AdminCategory }>(
            '/api/v1/admin/catalog/categories',
            categoryWriteBody(
              {
                parentCategoryId: input.parentCategoryId,
                slug: input.slug,
                name,
                ...(input.customFieldValues && Object.keys(input.customFieldValues).length > 0
                  ? { customFieldValues: input.customFieldValues }
                  : {}),
              },
              { confirmRedirectShadows },
            ),
          ),
        );
        // Cancelled at the redirect question: nothing was created, and the form stays as it is.
        if (!created) return;
        showStatus(t('categories.success.create'));
        setCreateUnderId(null);
        setCreateDirty(false);
        await refresh();
      } catch (err) {
        setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
        setUrlKeyErrors(urlKeyFieldErrors(err, t) ?? {});
        setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.create'));
      }
    },
    [refresh, t, showStatus, clearStatus, sendConfirmingShadows],
  );

  /**
   * The category write — the host part of the editor's one Save. The payload is the one this
   * form has always sent, plus the staged URL keys (feature 214); a refusal is said where it was
   * said before (the field it names, the screen's error) and rethrown, so the session writes no
   * panel after it (FR-015). A taken key is also said under its cell (FR-021).
   *
   * The body goes through `categoryWriteBody`. A key at a URL redirects rule's source is asked
   * about first (ruling OQ-4a, {@link sendConfirmingShadows}); cancelled, nothing is written and the
   * part fails with that said, so the edits stay staged and no panel after it is written.
   */
  const writeCategory = useCallback(
    async (id: string, draft: EditDraft): Promise<void> => {
      setCustomFieldErrors({});
      setUrlKeyErrors({});
      const payload: Record<string, unknown> = {};
      if (draft.customFieldValues !== undefined && Object.keys(draft.customFieldValues).length > 0) {
        payload['customFieldValues'] = draft.customFieldValues;
      }
      payload['slug'] = draft.slug;
      payload['parentCategoryId'] = draft.parentId === '' ? null : draft.parentId;
      const existing = categories.find((c) => c.id === id);
      payload['name'] = namePayload(existing?.name ?? {}, draft.names);
      let saved: boolean;
      try {
        saved = await sendConfirmingShadows((confirmRedirectShadows) =>
          apiClient.patch<{ data: AdminCategory }>(
            `/api/v1/admin/catalog/categories/${id}`,
            categoryWriteBody(payload, { staged: draft.urlKeys, confirmRedirectShadows }),
          ),
        );
      } catch (err) {
        setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
        setUrlKeyErrors(urlKeyFieldErrors(err, t) ?? {});
        setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.update'));
        throw err;
      }
      if (!saved) throw new Error(t('categories.urlKeys.shadows.cancelled'));
      // The keys are written: they are no longer staged, and the section shows what is stored now
      // (a partial save keeps the panel open).
      setDraftState((previous) =>
        previous !== null && previous.id === id ? { id, draft: { ...previous.draft, urlKeys: NO_STAGED_KEYS } } : previous,
      );
      setUrlKeysRevision((revision) => revision + 1);
      await refresh();
    },
    [refresh, categories, t, sendConfirmingShadows],
  );

  // --- The one Save (feature 180, WP-6) ---------------------------------------------------
  const session = useSaveSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // The open form's fields, tagged with the category they belong to.
  const [draftState, setDraftState] = useState<{ id: string; draft: EditDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const editingRecord = editing === null ? undefined : categoryById.get(editing);
  const draft: EditDraft | null =
    editing === null || editingRecord === undefined
      ? null
      : draftState?.id === editing
        ? draftState.draft
        : draftOf(editingRecord);
  const hostCount = draft !== null && editingRecord !== undefined ? hostChangeCount(draft, editingRecord) : 0;
  const totalUnsaved = hostCount + session.dirtyCount;

  const changeDraft = useCallback(
    (patch: Partial<EditDraft>): void => {
      if (editing === null || draft === null) return;
      setDraftState({ id: editing, draft: { ...draft, ...patch } });
      // The last save's summary belongs to it: an edit clears it (FR-016).
      sessionRef.current.clearOutcome();
      clearStatus();
    },
    [editing, draft, clearStatus],
  );

  const openEditor = useCallback(
    (id: string | null): void => {
      setDraftState(null);
      setCustomFieldErrors({});
      setUrlKeyErrors({});
      setEditing(id);
    },
    [setEditing],
  );

  /** The form's own checks (slug required and kebab-case), as the browser reports them. */
  const validateForm = (): ParticipantIssues => {
    const element = formRef.current;
    if (element === null || element.checkValidity()) return { fields: {} };
    element.reportValidity();
    const fields: Record<string, string> = {};
    for (const control of Array.from(element.elements)) {
      if (control instanceof HTMLInputElement && !control.validity.valid) {
        fields[control.name || control.id] = control.validationMessage || t('categories.error.update');
      }
    }
    return { fields };
  };

  /**
   * The one Save: the category write first (blocking), then every participant in zone order
   * (OQ-2 = A). True when every part saved; the editor then closes, as it did after a save.
   */
  const saveEdit = async (): Promise<boolean> => {
    if (editing === null || draft === null) return false;
    const id = editing;
    const toWrite = draft;
    const host: SavePart | null =
      hostCount > 0
        ? {
            id: 'host',
            label: t('categories.save.hostPartLabel'),
            blocking: true,
            count: hostCount,
            validate: async () => validateForm(),
            save: async () => writeCategory(id, toWrite),
          }
        : null;
    if (host === null && sessionRef.current.dirtyCount === 0) return false;
    setSaving(true);
    setError(null);
    clearStatus();
    try {
      const outcome = await sessionRef.current.run(host);
      if (outcome.result !== 'saved') return false;
      showStatus(t('categories.success.save'));
      openEditor(null);
      return true;
    } finally {
      setSaving(false);
    }
  };

  // --- The panel and its guard (#1507, #1606) ----------------------------------------------
  const panelKey = editing !== null ? `edit:${editing}` : createUnderId !== null ? `create:${createUnderId}` : null;
  const editDirty = totalUnsaved > 0;
  // Leaving the page or switching the panel asks once for every part: the kit's one guard
  // (Save and continue / Discard changes / Stay here). Save is offered for the editor's
  // changes; a half-filled create form can only be kept or discarded.
  const guard = useUnsavedChangesGuard({
    dirty: editDirty || createDirty,
    onSave: editDirty ? saveEdit : undefined,
    onDiscard: (): void => {
      session.discardAll();
      setDraftState(null);
      setCreateDirty(false);
    },
    title:
      editDirty && editingRecord !== undefined
        ? t('categories.guard.title', { name: label(editingRecord.name, editingRecord.slug) })
        : undefined,
    message: editDirty
      ? tPlural('catalog', 'categories.guard.body', totalUnsaved)
      : undefined,
  });

  /** Remembers the control a panel switch came from, so closing the panel can return to it. */
  const rememberOpener = (): void => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) returnFocusRef.current = active;
  };

  /** The name, or **Edit** in the menu: opens that category in the panel. */
  const requestEdit = (id: string): void => {
    if (editing === id) {
      panelHeadingRef.current?.focus();
      return;
    }
    rememberOpener();
    guard.confirm(() => {
      clearStatus();
      setCreateUnderId(null);
      setCreateDirty(false);
      openEditor(id);
    });
  };

  /**
   * Ruling Q1 — the URL-key tie warning's link, and a zone's (issue #2680): opens another
   * category in the panel through the unsaved-changes guard, as a row's name.
   */
  const openFromZone = (id: string): void => {
    if (categoryById.has(id)) requestEdit(id);
  };

  /** "New root category" or a row's "+": the create form in the panel. */
  const startCreate = (parentId: string): void => {
    if (editing === null && createUnderId === parentId) {
      panelHeadingRef.current?.focus();
      return;
    }
    rememberOpener();
    guard.confirm(() => {
      clearStatus();
      if (editing !== null) {
        session.discardAll();
        openEditor(null);
      }
      setCreateDirty(false);
      setCreateUnderId(parentId);
    });
  };

  /** Closes the panel without asking — Cancel is *Discard*, as it has always been. */
  const closePanel = (): void => {
    if (editing !== null) {
      session.discardAll();
      openEditor(null);
    }
    setCreateUnderId(null);
    setCreateDirty(false);
  };

  // Opening the panel (or switching what it holds) moves focus to its heading, so a keyboard
  // or screen-reader user lands where the form starts — below the tree on a narrow screen.
  // Closing it returns focus to the control that opened it, if that control is still there.
  const previousPanelKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousPanelKey.current;
    previousPanelKey.current = panelKey;
    if (panelKey !== null && panelKey !== previous) {
      const heading = panelHeadingRef.current;
      if (heading !== null) {
        heading.scrollIntoView?.({ block: 'nearest' });
        heading.focus({ preventScroll: true });
      }
    } else if (panelKey === null && previous !== null) {
      const opener = returnFocusRef.current;
      returnFocusRef.current = null;
      if (opener?.isConnected) opener.focus();
    }
  }, [panelKey]);

  /** The summary's "Show": the form's first marked field, else the form. */
  const showPart = (): void => {
    setTimeout(() => {
      const element = formRef.current;
      (element?.querySelector<HTMLElement>('[aria-invalid="true"], :invalid') ?? element)?.focus();
    }, 0);
  };

  // Feature 068 — activation toggle. Deactivating hides the category and its
  // whole branch from the storefront; the admin tree keeps showing it.
  const handleToggleActive = useCallback(
    async (id: string, next: boolean): Promise<void> => {
      clearStatus();
      setError(null);
      try {
        await apiClient.patch<{ data: AdminCategory }>(
          `/api/v1/admin/catalog/categories/${id}`,
          { isActive: next },
        );
        showStatus(next ? t('categories.success.activated') : t('categories.success.deactivated'));
        await refresh();
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.update'));
      }
    },
    [refresh, t, showStatus, clearStatus],
  );

  /** Feature 013 / US5 — the main image applies at once, outside the editor's Save. */
  const handleMainImage = useCallback(
    async (id: string, assetId: string | null): Promise<void> => {
      setError(null);
      try {
        await apiClient.patch<{ data: AdminCategory }>(`/api/v1/admin/catalog/categories/${id}`, {
          mainImageAssetId: assetId,
        });
        await refresh();
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.update'));
      }
    },
    [refresh, t],
  );

  const handleDelete = useCallback(
    async (cat: CategoryTreePickerCategory): Promise<void> => {
      const ok = await confirm({
        message: t('categories.deleteConfirm', { name: label(cat.name, cat.slug) }),
        confirmLabel: tc('common.action.delete'),
        destructive: true,
      });
      if (!ok) return;
      clearStatus();
      setError(null);
      try {
        await apiClient.delete<void>(`/api/v1/admin/catalog/categories/${cat.id}`);
        showStatus(t('categories.success.delete'));
        // The deleted category's editor, or a create form under it, has nothing left to edit.
        if (editing === cat.id) {
          session.discardAll();
          openEditor(null);
        }
        if (createUnderId === cat.id) setCreateUnderId(null);
        await refresh();
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('categories.error.delete'));
      }
    },
    [refresh, t, tc, confirm, showStatus, clearStatus, editing, createUnderId, session, openEditor],
  );

  const createParent = createUnderId !== null && createUnderId !== ROOT_PARENT ? categoryById.get(createUnderId) : undefined;
  const panelTitle =
    editingRecord !== undefined
      ? t(canWrite ? 'categories.panel.editTitle' : 'categories.panel.viewTitle', {
          name: label(editingRecord.name, editingRecord.slug),
        })
      : createParent !== undefined
        ? t('categories.panel.createChildTitle', { name: label(createParent.name, createParent.slug) })
        : t('categories.action.newRoot');
  const panelOpen = (editing !== null && draft !== null) || createUnderId !== null;

  return (
    <>
      <PageHeader
        title={t('categories.page.title')}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <InlineStatus {...statusProps} />
            {canWrite ? (
              <Button type="button" onClick={(): void => startCreate(ROOT_PARENT)}>
                <Plus />
                {t('categories.action.newRoot')}
              </Button>
            ) : null}
          </div>
        }
      />

      {error ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div
        className={cn(
          'grid items-start gap-4',
          panelOpen && 'xl:grid-cols-[minmax(0,1fr)_minmax(24rem,32rem)]',
        )}
      >
        <Card className="min-w-0">
          <CardContent>
            {/* Only the first read replaces the tree: a refresh after a write keeps the open
                editor mounted, its fields and its panels with it. */}
            {loading && categories.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('categories.loading')}</p>
            ) : tree.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('categories.empty')}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('categories.column.category')}</TableHead>
                    <TableHead>{t('categories.column.slug')}</TableHead>
                    <TableHead>{t('categories.column.sort')}</TableHead>
                    <TableHead>{t('categories.column.status')}</TableHead>
                    <TableHead>{t('categories.column.mainImage')}</TableHead>
                    <TableHead>
                      <span className="sr-only">{t('categories.column.actions')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {flattenCategoryTree(tree).map(({ category: c, depth }) => {
                    const record = categoryById.get(c.id);
                    const isActive = record?.isActive ?? true;
                    const name = label(c.name, c.slug);
                    const open = editing === c.id;
                    return (
                      <TableRow
                        key={c.id}
                        data-state={open ? 'selected' : undefined}
                        className={cn(
                          isActive ? undefined : 'opacity-60',
                          focusId === c.id && 'bg-muted ring-2 ring-inset ring-ring focus-visible:outline-none',
                        )}
                        {...(focusId === c.id
                          ? { 'aria-current': 'true' as const, tabIndex: -1, ref: focusRow }
                          : {})}
                      >
                        <TableCell style={{ paddingLeft: depth * 24 + 8 }}>
                          {/* The name is the way in (the issue's "name click = Edit"): the row's
                              most frequent action is its largest target (Fitts). */}
                          <button
                            type="button"
                            className={cn(
                              'rounded-sm text-left font-medium underline-offset-4 hover:underline',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              !isActive && 'text-muted-foreground line-through',
                            )}
                            aria-expanded={open}
                            {...(open ? { 'aria-controls': panelId } : {})}
                            onClick={(): void => requestEdit(c.id)}
                          >
                            {name}
                          </button>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{c.slug}</TableCell>
                        <TableCell>{c.sortOrder}</TableCell>
                        <TableCell>
                          <Badge variant={isActive ? 'success' : 'secondary'}>
                            {isActive
                              ? t('categories.status.active')
                              : t('categories.status.inactive')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <CategoryThumbnail assetId={record?.mainImageAssetId ?? null} />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1">
                            {canWrite ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                aria-label={t('categories.action.newChildOf', { name })}
                                title={t('categories.action.newChildOf', { name })}
                                onClick={(): void => startCreate(c.id)}
                              >
                                <Plus aria-hidden="true" />
                              </Button>
                            ) : null}
                            <RowActionMenu label={t('categories.action.menu', { name })}>
                              <RowActionMenuItem onSelect={(): void => requestEdit(c.id)}>
                                {canWrite ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                {canWrite ? t('categories.action.edit') : t('categories.action.view')}
                              </RowActionMenuItem>
                              {hasContentEditor ? (
                                <RowActionMenuItem asChild>
                                  <Link to={`/catalog/categories/${c.id}/content`}>
                                    <FileText aria-hidden="true" />
                                    {t('categories.action.content')}
                                  </Link>
                                </RowActionMenuItem>
                              ) : null}
                              {canWrite ? (
                                <>
                                  <RowActionMenuItem onSelect={(): void => void handleToggleActive(c.id, !isActive)}>
                                    {isActive ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                    {isActive
                                      ? t('categories.action.deactivate')
                                      : t('categories.action.activate')}
                                  </RowActionMenuItem>
                                  <RowActionMenuSeparator />
                                  <RowActionMenuItem destructive onSelect={(): void => void handleDelete(c)}>
                                    <Trash2 aria-hidden="true" />
                                    {t('categories.action.delete')}
                                  </RowActionMenuItem>
                                </>
                              ) : null}
                            </RowActionMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {panelOpen ? (
          <Card
            id={panelId}
            role="region"
            aria-labelledby={`${panelId}-title`}
            className="min-w-0 xl:sticky xl:top-4 xl:max-h-[calc(100dvh-5.5rem)] xl:overflow-y-auto"
          >
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle id={`${panelId}-title`} ref={panelHeadingRef} tabIndex={-1} className="focus:outline-none">
                  {panelTitle}
                </CardTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={t('categories.panel.close')}
                  title={t('categories.panel.close')}
                  disabled={saving}
                  onClick={(): void => guard.confirm(closePanel)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              {editing !== null && draft !== null && editingRecord !== undefined ? (
                <>
                  <EditForm
                    category={editingRecord}
                    categories={categories}
                    draft={draft}
                    onDraft={changeDraft}
                    channelLanguages={channelLanguages}
                    values={editingRecord.customFieldValues ?? EMPTY_VALUES}
                    customFields={canSeeCustomFields ? { errors: customFieldErrors } : null}
                    canWrite={canWrite}
                    urlKeyErrors={urlKeyErrors}
                    urlKeysRevision={urlKeysRevision}
                    onOpenCategory={openFromZone}
                    saveSession={session.handle}
                    changeCount={totalUnsaved}
                    saving={saving || session.saving}
                    formRef={formRef}
                    summary={
                      showSummary(session.lastOutcome) || session.notices.length > 0 ? (
                        <SaveSessionSummary
                          outcome={showSummary(session.lastOutcome) ? session.lastOutcome : null}
                          notices={session.notices}
                          onShow={showPart}
                        />
                      ) : null
                    }
                    onCancel={closePanel}
                    onSubmit={(): void => void saveEdit()}
                  />
                  {/* After the Save row on purpose: the main image applies at once and is
                      not one of the changes Save counts (feature 180, FR-052). */}
                  <CategoryMainImage
                    mainImageAssetId={editingRecord.mainImageAssetId ?? null}
                    canWrite={canWrite}
                    onChange={(assetId): void => void handleMainImage(editingRecord.id, assetId)}
                  />
                  {/* Issue #2680, part 3b — the contributed sections that write at once, after
                      the main image and outside what Save covers: `sales_channels`' channel
                      membership. They join no save session, so the zone carries none. */}
                  <AdminZone
                    name="category.editor.immediate"
                    props={{ categoryId: editingRecord.id, openCategory: openFromZone }}
                  />
                </>
              ) : createUnderId !== null ? (
                <CreateForm
                  key={createUnderId}
                  channelLanguages={channelLanguages}
                  slugError={urlKeyErrors[GLOBAL_URL_KEY_SCOPE]}
                  customFields={canSeeCustomFields ? { errors: customFieldErrors } : null}
                  onDirtyChange={setCreateDirty}
                  onCancel={closePanel}
                  onSubmit={(input): void =>
                    void handleCreate({
                      parentCategoryId: createUnderId === ROOT_PARENT ? null : createUnderId,
                      ...input,
                    })
                  }
                />
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </div>
      {confirmDialog}
      {guard.dialog}
    </>
  );
}

function CreateForm({
  channelLanguages,
  slugError,
  customFields,
  onDirtyChange,
  onSubmit,
  onCancel,
}: {
  channelLanguages: ChannelLanguagesState;
  /** Feature 214 — the Global key's refusal (a taken key), naming the holder. */
  slugError: string | undefined;
  customFields: CustomFieldsSlot | null;
  /** Whether the form holds anything a switch of the panel would lose. */
  onDirtyChange: (dirty: boolean) => void;
  onSubmit: (input: {
    slug: string;
    names: Record<string, string>;
    customFieldValues?: Record<string, unknown>;
  }) => void;
  onCancel: () => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const { language } = useTranslationContext();
  const fieldId = useId();
  const [slug, setSlug] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, unknown>>({});
  // A new category stores nothing yet; the admin language's canonical tag is the fallback field.
  const offer = offerContentLanguages(channelLanguages, [], contentLanguageFallback([], language));
  // The slug follows the first name given, in the fields' order, until the operator edits it
  // (Tesler; DS-22, #1450).
  const firstName = offer.editable.map((code) => names[code] ?? '').find((value) => value !== '') ?? '';
  const slugField = useDerivedKey({ source: firstName, value: slug, onChange: setSlug });
  const dirty =
    Object.values(names).some((value) => value !== '') ||
    slug !== '' ||
    Object.values(customFieldValues).some((value) => value !== undefined && value !== null && value !== '');
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent): void => {
        e.preventDefault();
        const sentSlug = slugField.commit();
        const sentNames = Object.fromEntries(offer.editable.map((code) => [code, names[code] ?? '']));
        onSubmit({ slug: sentSlug, names: sentNames, ...(customFields ? { customFieldValues } : {}) });
      }}
    >
      <LocalizedTextFields
        idBase={`${fieldId}-name`}
        offer={offer}
        fieldLabel={(name): string => t('categories.field.nameIn', { language: name })}
        values={names}
        onChange={(code, value): void => setNames((previous) => ({ ...previous, [code]: value }))}
      />
      <SlugField
        id={`${fieldId}-slug`}
        value={slug}
        onChange={slugField.onChange}
        onBlur={slugField.onBlur}
        hint={t('categories.field.slugHint')}
        error={slugError}
      />
      {customFields ? (
        <CustomFieldValuesPanel
          entityType="category"
          values={EMPTY_VALUES}
          onChange={setCustomFieldValues}
          fieldErrors={customFields.errors}
          language={language}
        />
      ) : null}
      <div className="flex gap-2">
        <Button type="submit">{t('categories.action.create')}</Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('categories.action.cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The slug input both forms share — labelled "URL key" since feature 214, being the category's
 * Global URL key: lower-case kebab-case, required, its rule said in a hint. Read-only without
 * `catalog:write`; a taken key is said below it, naming the holder (FR-021).
 */
function SlugField({
  id,
  value,
  onChange,
  onBlur,
  hint,
  readOnly = false,
  error,
}: {
  id: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
  hint: string;
  readOnly?: boolean;
  error?: string | undefined;
}): ReactNode {
  const t = useTranslation('catalog');
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('categories.field.slug')}</Label>
      <Input
        id={id}
        name="slug"
        className="font-mono read-only:border-dashed read-only:bg-secondary read-only:text-muted-foreground"
        value={value}
        onChange={onChange}
        {...(onBlur ? { onBlur } : {})}
        readOnly={readOnly}
        required
        maxLength={160}
        pattern="[a-z0-9]+(-[a-z0-9]+)*"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function EditForm({
  category,
  categories,
  draft,
  onDraft,
  channelLanguages,
  values,
  customFields,
  canWrite,
  urlKeyErrors,
  urlKeysRevision,
  onOpenCategory,
  saveSession,
  changeCount,
  saving,
  formRef,
  summary,
  onSubmit,
  onCancel,
}: {
  category: CategoryTreePickerCategory;
  categories: AdminCategory[];
  /** The form's fields, held by the tree (feature 180, WP-6). */
  draft: EditDraft;
  onDraft: (patch: Partial<EditDraft>) => void;
  channelLanguages: ChannelLanguagesState;
  /** The category's stored custom-field bag, the embedded panel's start. */
  values: Record<string, unknown>;
  customFields: CustomFieldsSlot | null;
  /** Without `catalog:write` every field is read-only (feature 214, FR-022; issue #2800). */
  canWrite: boolean;
  /** Feature 214 (FR-021) — the last Save's refused keys, by scope id. */
  urlKeyErrors: Readonly<Record<string, string>>;
  /** Feature 214 — changes after each category write: the URL-key section reads again. */
  urlKeysRevision: number;
  /**
   * Feature 214 (ruling Q1) — opens another category in the panel: the URL-key tie warning's link,
   * and the zones' `openCategory` (issue #2680).
   */
  onOpenCategory: (categoryId: string) => void;
  /** The editor's save session, handed to `category.editor.after` (FR-050). */
  saveSession: EditorSaveSessionHandle;
  /** The form's own changes plus every participant's. */
  changeCount: number;
  saving: boolean;
  formRef: RefObject<HTMLFormElement | null>;
  /** The outcome of the last Save, at the top of the form. */
  summary: ReactNode;
  onSubmit: () => void;
  onCancel: () => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const tc = useTranslation('core');
  const { language, tPlural } = useTranslationContext();
  const adminName = useAdminName();
  const fieldId = useId();
  // Issue #2680 — a contributor's link to another category opens it here, through the guard.
  const zoneProps = { categoryId: category.id, saveSession, openCategory: onOpenCategory };
  const contributions = useAdminZone('category.editor.after', zoneProps);
  const inert = changeCount === 0 || saving;
  const saveLabel = saving
    ? tc('saveSession.action.saving')
    : changeCount > 0
      ? tPlural('core', 'saveSession.action.count', changeCount)
      : t('categories.action.save');
  return (
    <form
      ref={formRef}
      className="space-y-4"
      onSubmit={(e: FormEvent): void => {
        e.preventDefault();
        if (!inert) onSubmit();
      }}
    >
      {summary}
      {canWrite ? null : <p className="text-sm text-muted-foreground">{t('categories.readOnly')}</p>}
      <LocalizedTextFields
        idBase={`${fieldId}-name`}
        fieldLabel={(name): string => t('categories.field.nameIn', { language: name })}
        offer={offerContentLanguages(channelLanguages, Object.keys(category.name), contentLanguageFallback(Object.keys(category.name), language))}
        values={draft.names}
        onChange={(code, value): void => onDraft({ names: { ...draft.names, [code]: value } })}
        disabled={!canWrite}
      />
      {/* An existing slug is the category's storefront address: it is not re-derived from a
          renamed category, only lower-cased as typed. */}
      <SlugField
        id={`${fieldId}-slug`}
        value={draft.slug}
        onChange={(e): void => onDraft({ slug: e.target.value.toLowerCase() })}
        hint={t('categories.field.slugEditHint')}
        readOnly={!canWrite}
        error={urlKeyErrors[GLOBAL_URL_KEY_SCOPE]}
      />
      {/* Feature 214 (US4) — the Channel and Channel × language keys, staged into this form's
          draft and saved by its one Save. */}
      <CategoryUrlKeysSection
        categoryId={category.id}
        globalKey={draft.slug}
        canWrite={canWrite}
        staged={draft.urlKeys}
        onStage={(scopeId, op): void => {
          const next = { ...draft.urlKeys };
          if (op === undefined) delete next[scopeId];
          else next[scopeId] = op;
          onDraft({ urlKeys: next });
        }}
        errors={urlKeyErrors}
        reloadKey={urlKeysRevision}
        onOpenCategory={onOpenCategory}
      />
      <div className="space-y-2">
        <Label htmlFor={`${fieldId}-parent`}>{t('categories.field.parent')}</Label>
        <Select
          id={`${fieldId}-parent`}
          value={draft.parentId}
          disabled={!canWrite}
          onChange={(e): void => onDraft({ parentId: e.target.value })}
        >
          <option value="">{t('categories.field.parentRoot')}</option>
          {categories
            .filter((c) => c.id !== category.id)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {adminName(c.name, c.slug)} ({c.slug})
              </option>
            ))}
        </Select>
      </div>
      {/* Feature 175 — embedded rather than saving on its own: the panel's own
          button would be a second submit inside this form. Its bag travels in
          the same `PATCH …/categories/:id` as the rest of the edit — the host
          part of the one Save. */}
      {customFields ? (
        <CustomFieldValuesPanel
          entityType="category"
          values={draft.customFieldValues === undefined ? values : { ...values, ...draft.customFieldValues }}
          storedValues={values}
          onChange={(bag): void => onDraft({ customFieldValues: bag })}
          readOnly={!canWrite}
          fieldErrors={customFields.errors}
          language={language}
        />
      ) : null}
      {/* Feature 091 / P7a — the place at the end of the category editor's form,
          before its Save row (feature 180, FR-052): what Save covers sits above
          it. `price_lists` contributes its display-mode override here, as a part
          of this form's Save; this screen used to import that control by path and
          hand it `catalog`'s own label and hint, which a host cannot do for a
          contributor it does not know.

          The separator is this form's chrome and must not render alone, so it
          is behind the count `useAdminZone` already filtered by both presence
          axes and each contributor's permission — `delivery_methods`' own
          integrations card, applied to a rule instead of a panel. */}
      {contributions.length > 0 ? (
        <div className="space-y-2 pt-3 border-t mt-2">
          <AdminZone name="category.editor.after" props={zoneProps} />
        </div>
      ) : null}
      {/* Without `catalog:write` Save covers only what a contributed panel staged: its write has
          its own permission, so it is offered once there is such a change. */}
      {canWrite || changeCount > 0 ? (
        <div className="flex gap-2">
          <Button
            type="submit"
            // aria-disabled, not disabled: focus stays on Save after it has saved (WCAG 2.4.3).
            aria-disabled={inert}
            aria-busy={saving || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            {saveLabel}
          </Button>
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            {t('categories.action.cancel')}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** The row's 32 px main-image thumbnail (Picture Superiority), or a dash when there is none. */
function CategoryThumbnail({ assetId }: { assetId: string | null }): ReactNode {
  const t = useTranslation('catalog');
  const [failed, setFailed] = useState<string | null>(null);
  if (assetId === null) {
    return (
      <span className="text-xs text-muted-foreground">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{t('categories.mainImage.none')}</span>
      </span>
    );
  }
  if (failed === assetId) {
    return (
      <span
        className="inline-flex size-8 items-center justify-center rounded border bg-muted text-muted-foreground"
        title={t('categories.mainImage.unavailable')}
      >
        <ImageOff className="size-4" aria-hidden="true" />
        <span className="sr-only">{t('categories.mainImage.unavailable')}</span>
      </span>
    );
  }
  return (
    <img
      src={assetFileUrl(assetId)}
      alt=""
      width={32}
      height={32}
      loading="lazy"
      className="size-8 rounded border object-cover"
      onError={(): void => setFailed(assetId)}
    />
  );
}

// — Feature 013 / US5 — the Library picker for the Category main image, in the editor panel.

function CategoryMainImage({
  mainImageAssetId,
  canWrite,
  onChange,
}: {
  mainImageAssetId: string | null;
  /** Without `catalog:write` the image is shown with nothing to change it. */
  canWrite: boolean;
  onChange: (id: string | null) => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <EditorSection as="h3" title={t('categories.mainImage.title')} action={canWrite ? <ImmediateBadge /> : null}>
      <div className="flex flex-wrap items-center gap-3">
        {mainImageAssetId ? (
          <img
            src={assetFileUrl(mainImageAssetId)}
            alt={t('categories.mainImage.title')}
            width={64}
            height={64}
            className="size-16 rounded border object-cover"
          />
        ) : (
          <span className="text-sm text-muted-foreground">{t('categories.mainImage.none')}</span>
        )}
        {canWrite ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={pickerOpen}
            onClick={(): void => setPickerOpen((v) => !v)}
          >
            <ImageIcon aria-hidden="true" />
            {pickerOpen
              ? t('categories.action.cancel')
              : mainImageAssetId
                ? t('categories.mainImage.change')
                : t('categories.mainImage.pick')}
          </Button>
        ) : null}
        {canWrite && mainImageAssetId ? (
          <Button type="button" variant="ghost" size="sm" onClick={(): void => onChange(null)}>
            {t('categories.mainImage.clear')}
          </Button>
        ) : null}
      </div>
      {pickerOpen ? (
        <AssetPicker
          acceptMimePrefix="image/"
          allowUpload
          onSelect={(a): void => {
            onChange(a.id);
            setPickerOpen(false);
          }}
          onClose={(): void => setPickerOpen(false)}
        />
      ) : null}
    </EditorSection>
  );
}

/**
 * The default export a route declaration's dynamic-import factory resolves
 * (feature 091, R6). The named export stays: it is the spelling this module's
 * own siblings and tests use.
 */
export default CategoriesTree;

/**
 * Ruling OQ-4a — the addresses of a `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`, one line each with
 * its sales channel and what the category does to its URL redirects rule there. An address with two
 * rules of the same effect on one channel (one per language and one for all) is listed once.
 *
 * `applies` is the rule's own value: an "always" rule gives way to the category on a closed channel
 * or when its target is not public (spec 213's lazy tier), which the backend cannot see for the
 * target, so that exception is stated once whenever an "always" line is listed (review of PR #2834).
 */
function RedirectShadowList({ shadows }: { shadows: readonly RedirectShadow[] }): ReactNode {
  const t = useTranslation('catalog');
  const lineKey = (shadow: RedirectShadow): string => `${shadow.channelId} ${shadow.applies} ${shadow.path}`;
  const lines = [...new Map(shadows.map((shadow) => [lineKey(shadow), shadow])).values()];
  return (
    <div className="space-y-2">
      <p>{t('categories.urlKeys.shadows.body')}</p>
      <ul className="list-disc space-y-1 pl-5">
        {lines.map((shadow) => (
          <li key={lineKey(shadow)}>
            {t(shadow.applies === 'always' ? 'categories.urlKeys.shadows.always' : 'categories.urlKeys.shadows.if_not_found', {
              channel: shadow.channelCode,
              path: shadow.path,
            })}
          </li>
        ))}
      </ul>
      {lines.some((shadow) => shadow.applies === 'always') && <p>{t('categories.urlKeys.shadows.alwaysException')}</p>}
      <p className="text-muted-foreground">{t('categories.urlKeys.shadows.hint')}</p>
    </div>
  );
}
