import { useCallback, useEffect, useId, useRef, useState, type RefObject, type ReactNode } from 'react';
import { AlertCircle, House, RotateCcw } from 'lucide-react';
import {
  ERROR_CODES,
  SEO_PAGE_ROBOTS_TOKENS,
  SEO_PRODUCT_META_MAX,
  ogImageUrlSchema,
  type ResolvedMeta,
  type SeoDirectiveStatus,
  type SeoEntityType,
  type SeoPageRobotsToken,
  type UpsertSeoMetaOverrideRequest,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Input,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { contentLanguageName, ModalDialog, useChannelLanguages, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { CanonicalTargetField } from '../components/CanonicalTargetField.js';
import { DirectiveStatusList, DirectiveStatusSkeleton } from '../components/DirectiveStatusList.js';
import { NoindexCanonicalWarning } from '../components/NoindexCanonicalWarning.js';
import { RobotsSelect } from '../components/RobotsSelect.js';
import { canonicalFieldProblem, canonicalKindOf } from '../lib/directives.js';
import { channelLabelOf, useChannelNames } from '../lib/use-channel-names.js';
import { useStatusTargetLabel } from '../lib/use-page-name.js';

/**
 * Feature 163 (T128, US8; `contracts/seo-media-attachments.md` §1) — one entity's meta
 * override at one scope: a category or a CMS page, by language. Feature 174 (FR-094): a
 * product's SEO is edited in the product editor at the editor scope; the SEO screen offers
 * only a link there, so this editor has no product mode. "Use inherited" deletes exactly the
 * selected scope's row.
 *
 * Review round D+F (C-2, D5): a scope loads as soon as it is selected (Load stays as a
 * refresh; a typed locale loads on Enter, blur or Load), the selectors are disabled
 * while a request is in flight and an answer for a scope no longer selected is
 * dropped, so a save can only ever write the scope on screen. Switching away from an
 * unsaved draft and "use inherited" both ask first. A product's editor waits for its
 * channel list, so nothing can be saved to "every channel" by default.
 *
 * `specs/220-page-robots-canonical/` T040 (FR-004, FR-006, FR-007, FR-018) — an *Indexing* section
 * per language: the row's robots directive and canonical page, saved by the same `PUT`. A directive
 * or a text the operator did not change is not sent, so a metadata save never rewrites (or re-checks)
 * a stored canonical, and no save writes back a value somebody else has changed since the read. A
 * refused canonical (`422 SEO_CANONICAL_INVALID`) shows its reason beside the field, the screen says
 * that nothing was saved, and the focus moves to the refused control; where the canonical applies, per
 * channel and language, is the read's `directives.status`, the home page flagged.
 *
 * Issue #2926 (US4 scenario 4) — `catalog:read` opens the editor read-only: every field is disabled,
 * Save and "use inherited" are not offered, and one sentence says why. Languages still switch.
 *
 * The language is picked from the sales channels' languages, and those the page holds an override in:
 * a typed one the shop does not have was saved and never shown. Only where the channels cannot be read is it typed, as before. Leaving the
 * screen, or picking another page through {@link SeoMetaScopeEditorProps.leaveRef}, asks about an
 * unsaved draft, and an Open Graph image address the server would refuse is said at its field.
 */

const FALLBACK_LOCALE = 'en-US';

interface MetaOverrideFields {
  title: string | null;
  description: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImageUrl: string | null;
}

const EMPTY_DRAFT: MetaOverrideFields = {
  title: null,
  description: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
};

const OVERRIDE_FIELDS: ReadonlyArray<keyof MetaOverrideFields> = [
  'title',
  'description',
  'ogTitle',
  'ogDescription',
  'ogImageUrl',
];

/** The language row's directives and where its canonical applies (`directives-api.md` §2). */
interface DirectivesView {
  robots: SeoPageRobotsToken | null;
  canonical: string | null;
  status: SeoDirectiveStatus[];
}

interface MetaEnvelope {
  data: {
    resolved: ResolvedMeta;
    override: MetaOverrideFields | null;
    /** The languages this page holds an override in; absent from a backend that does not say. */
    overrideLanguages?: string[];
    /** Absent where the backend cannot evaluate directives: the section is not shown. */
    directives?: DirectivesView;
  };
}

/** The directives as the section holds them; compared with the read to decide what is sent. */
interface DirectivesDraft {
  robots: SeoPageRobotsToken | null;
  canonical: string | null;
}

const EMPTY_DIRECTIVES: DirectivesDraft = { robots: null, canonical: null };

const ROBOTS: ReadonlySet<string> = new Set(SEO_PAGE_ROBOTS_TOKENS);

function directivesDraftOf(view: DirectivesView | undefined): DirectivesDraft {
  if (!view) return EMPTY_DIRECTIVES;
  return {
    robots: view.robots !== null && ROBOTS.has(view.robots) ? view.robots : null,
    canonical: view.canonical,
  };
}

/** The `details.reason` of a refused canonical, or `null` for any other failure. */
function canonicalRefusalOf(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.envelope.error.code !== ERROR_CODES.SEO_CANONICAL_INVALID) return null;
  const details = err.envelope.error.details as { reason?: unknown } | undefined;
  // A reason this build cannot read is still a refusal: shown without a reason (`@extensible`).
  return typeof details?.reason === 'string' ? details.reason : 'unknown';
}

/** Whether a failure is a validation refusal naming `robots`. */
function isRobotsRefusal(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.envelope.error.code !== ERROR_CODES.VALIDATION_FAILED) return false;
  const details = err.envelope.error.details;
  return Array.isArray(details) && details.some((issue) => issue.path === 'robots');
}

/** One addressable row: `channelId` `''` = the language row; `locale` `''` = the whole channel. */
interface Scope {
  channelId: string;
  locale: string;
}

export interface SeoMetaScopeEditorProps {
  /** Feature 174 (FR-094): a product's SEO is edited in the product editor, not here. */
  entityType: Exclude<SeoEntityType, 'product'>;
  entityId: string;
  /** Filled while the editor is shown: runs an action that would drop the draft, asking first. */
  leaveRef?: RefObject<((action: () => void) => void) | null>;
  /**
   * Spec 216 — the language a deep link names (a Recent imports conflict): the editor opens on it,
   * and moves to it again each time `linkSeq` changes, asking first over an unsaved draft. Without
   * it the editor opens on `en-US`.
   */
  linkedLanguage?: string | undefined;
  /** Bumped by the page for every deep link it applies. */
  linkSeq?: number;
}

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * Issue #3181 — the spelling a page's override is stored under: the language as named, or the stored
 * one that differs from it only in letter case. Rows are matched by exact spelling, so a row typed as
 * `en-us` in an earlier release is read, saved and removed only under that spelling.
 */
function storedSpelling(stored: readonly string[], language: string): string {
  if (stored.includes(language)) return language;
  return stored.find((code) => code.toLowerCase() === language.toLowerCase()) ?? language;
}

/** The scope's query string: `channelId` and `locale` as selected; neither = the `en-US` language row. */
function scopeQuery({ channelId, locale }: Scope): string {
  const params = new URLSearchParams();
  if (channelId) params.set('channelId', channelId);
  if (locale) params.set('locale', locale);
  if (!channelId && !locale) params.set('locale', FALLBACK_LOCALE);
  return params.toString();
}

function draftOf(override: MetaOverrideFields | null): MetaOverrideFields {
  return {
    title: override?.title ?? null,
    description: override?.description ?? null,
    ogTitle: override?.ogTitle ?? null,
    ogDescription: override?.ogDescription ?? null,
    ogImageUrl: override?.ogImageUrl ?? null,
  };
}

/** The fields that differ from what the scope holds (`null` and `''` read alike). */
function changedFields(draft: MetaOverrideFields, override: MetaOverrideFields | null): Partial<MetaOverrideFields> {
  const saved = draftOf(override);
  return Object.fromEntries(
    OVERRIDE_FIELDS.filter((field) => (draft[field] ?? '') !== (saved[field] ?? '')).map((field) => [field, draft[field]]),
  );
}

export function SeoMetaScopeEditor({
  entityType,
  entityId,
  linkedLanguage,
  linkSeq = 0,
  leaveRef,
}: SeoMetaScopeEditorProps): ReactNode {
  const tCore = useTranslation('core');
  const t = useTranslation('seo') as Translate;
  const languageId = useId();
  const ogImageErrorId = useId();
  const effectiveHeadingId = useId();
  const discardBodyId = useId();
  const inheritBodyId = useId();
  const fieldIds = {
    title: useId(),
    description: useId(),
    ogTitle: useId(),
    ogDescription: useId(),
    ogImageUrl: useId(),
  };
  const ogImageId = fieldIds.ogImageUrl;

  const [scope, setScope] = useState<Scope>({ channelId: '', locale: linkedLanguage ?? FALLBACK_LOCALE });
  /** The free-text locale of the language row, applied on Enter, blur or Load. */
  const [localeText, setLocaleText] = useState(linkedLanguage ?? FALLBACK_LOCALE);
  const [meta, setMeta] = useState<MetaEnvelope['data'] | null>(null);
  /** The languages with a stored override, kept while another language loads. */
  const [storedLanguages, setStoredLanguages] = useState<readonly string[]>([]);
  const [draft, setDraft] = useState<MetaOverrideFields>(EMPTY_DRAFT);
  const [directivesDraft, setDirectivesDraft] = useState<DirectivesDraft>(EMPTY_DIRECTIVES);
  /** `details.reason` of the last save's `422 SEO_CANONICAL_INVALID`, until the canonical changes. */
  const [canonicalRefusal, setCanonicalRefusal] = useState<string | null>(null);
  /** The message of the last save's refusal of `robots`, until the robots choice changes. */
  const [robotsRefusal, setRobotsRefusal] = useState<string | null>(null);
  /** Whether the last save was held back by an Open Graph image address the server refuses. */
  const [ogImageRefused, setOgImageRefused] = useState(false);
  /** Bumped by every load that lands: the canonical field starts again from the read. */
  const [loaded, setLoaded] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** A scope change waiting on "discard the unsaved draft?". */
  const [pendingScope, setPendingScope] = useState<Scope | null>(null);
  const [confirmInherit, setConfirmInherit] = useState(false);
  // Read here, not in the section: a language switch unmounts it, and the names stay the same.
  const channelNames = useChannelNames();
  const { hasPermission } = useAuth();
  const readOnly = !hasPermission('catalog:write');
  const mayListChannels = hasPermission('sales_channels:read');
  const indexingRef = useRef<HTMLDivElement>(null);
  const refused = canonicalRefusal !== null || robotsRefusal !== null;
  // A refused save takes the operator to the setting to correct, whichever control holds it.
  useEffect(() => {
    if (refused) indexingRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);
  /** Bumped by every load; an answer carrying an older number is for a scope no longer shown. */
  const loadSeq = useRef(0);

  const metaPath = `/api/v1/admin/seo/meta/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`;

  // Read through a ref: an admin-language switch must not re-run the load effect and drop
  // an unsaved draft without the discard question.
  const tCoreRef = useRef(tCore);
  tCoreRef.current = tCore;

  /** The same language in another letter case: loaded again, with no message or draft of its own to drop. */
  const respell = useCallback((locale: string): void => {
    setScope((current) => ({ ...current, locale }));
    setLocaleText(locale);
  }, []);

  const load = useCallback(
    async (target: Scope): Promise<void> => {
      const seq = ++loadSeq.current;
      setBusy(true);
      setError(null);
      try {
        const res = await apiClient.get<MetaEnvelope>(`${metaPath}?${scopeQuery(target)}`);
        if (seq !== loadSeq.current) return;
        const held = res.data.overrideLanguages ?? [];
        setStoredLanguages(held);
        const spelled = storedSpelling(held, target.locale);
        if (spelled !== target.locale) {
          // The row of this language is stored in another letter case: that row is the one to edit.
          respell(spelled);
          return;
        }
        setMeta(res.data);
        setDraft(draftOf(res.data.override));
        setDirectivesDraft(directivesDraftOf(res.data.directives));
        setCanonicalRefusal(null);
        setRobotsRefusal(null);
        setOgImageRefused(false);
        setLoaded((n) => n + 1);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setError(err instanceof ApiError ? err.envelope.error.message : tCoreRef.current('seo.meta.error.load'));
        setMeta(null);
      } finally {
        if (seq === loadSeq.current) setBusy(false);
      }
    },
    [metaPath, respell],
  );

  // A scope loads as soon as it is selected (D5).
  useEffect(() => {
    void load(scope);
  }, [scope, load]);

  const storedDirectives = directivesDraftOf(meta?.directives);
  const directivesDirty =
    meta?.directives !== undefined &&
    (directivesDraft.robots !== storedDirectives.robots || directivesDraft.canonical !== storedDirectives.canonical);
  const dirty = meta !== null && (Object.keys(changedFields(draft, meta.override)).length > 0 || directivesDirty);

  const applyScope = useCallback((next: Scope): void => {
    setPendingScope(null);
    setStatus('');
    setMeta(null);
    setDraft(EMPTY_DRAFT);
    setDirectivesDraft(EMPTY_DIRECTIVES);
    setCanonicalRefusal(null);
    setRobotsRefusal(null);
    setOgImageRefused(false);
    setScope(next);
    if (!next.channelId) setLocaleText(next.locale);
  }, []);

  // A shop without the first-offered language opens on one it has.
  const openServed = (first: string): void => {
    if (!dirty) applyScope({ channelId: '', locale: first });
  };

  /** Every scope change passes here: an unsaved draft is discarded only when the operator says so. */
  const requestScope = (named: Scope): void => {
    const next = { ...named, locale: storedSpelling(storedLanguages, named.locale) };
    if (next.channelId === scope.channelId && next.locale === scope.locale) return;
    if (dirty) {
      setPendingScope(next);
      return;
    }
    applyScope(next);
  };

  // A deep link applied again (the same conflict twice, or another language of this page) moves to
  // its language; on mount the scope already is it, so nothing happens. Read through refs: only a
  // new link may move the scope, never a re-render.
  const requestScopeRef = useRef(requestScope);
  requestScopeRef.current = requestScope;
  const linkedLanguageRef = useRef(linkedLanguage);
  linkedLanguageRef.current = linkedLanguage;
  useEffect(() => {
    const language = linkedLanguageRef.current;
    if (language !== undefined) requestScopeRef.current({ channelId: '', locale: language });
  }, [linkSeq]);

  /** The typed locale of the language row: a new one is a scope change, the same one a refresh. */
  const commitLocaleText = (): boolean => {
    const typed = storedSpelling(storedLanguages, localeText.trim());
    if (typed === scope.locale) {
      setLocaleText(typed);
      return false;
    }
    requestScope({ channelId: '', locale: typed });
    return true;
  };

  /** A language tag as stored, in its canonical case (`de-DE`), as in the catalog admin (#501, #1102). */
  const scopeName = (target: Scope): string => {
    return t('metaScope.scope.language', { language: target.locale || FALLBACK_LOCALE });
  };

  /** Resolves `true` once the draft is stored. */
  const save = useCallback(async (): Promise<boolean> => {
    const target = scope;
    const changed = changedFields(draft, meta?.override ?? null);
    // An address stored before the rule stays as it is until it is changed.
    if (changed.ogImageUrl && !ogImageUrlSchema.safeParse(changed.ogImageUrl).success) {
      setStatus('');
      setOgImageRefused(true);
      document.getElementById(ogImageId)?.focus();
      return false;
    }
    setBusy(true);
    setError(null);
    setStatus('');
    // Cleared first, so that a second refusal is announced and takes the focus as the first did.
    setCanonicalRefusal(null);
    setRobotsRefusal(null);
    // Only what the operator changed is sent: a field left out keeps what the row holds by now.
    const stored = directivesDraftOf(meta?.directives);
    const withDirectives = meta?.directives !== undefined;
    const body: UpsertSeoMetaOverrideRequest = {
      ...(target.channelId ? { channelId: target.channelId } : {}),
      ...(target.locale ? { locale: target.locale } : target.channelId ? {} : { locale: FALLBACK_LOCALE }),
      ...changed,
      ...(withDirectives && directivesDraft.robots !== stored.robots ? { robots: directivesDraft.robots } : {}),
      ...(withDirectives && directivesDraft.canonical !== stored.canonical ? { canonical: directivesDraft.canonical } : {}),
    };
    try {
      await apiClient.put(metaPath, body);
      setStatus(tCore('seo.meta.info.saved'));
    } catch (err) {
      const refusal = canonicalRefusalOf(err);
      const robotsRefused = isRobotsRefusal(err);
      if (refusal !== null) {
        // Said beside the canonical field, where it can be corrected; the draft stays as typed.
        setCanonicalRefusal(refusal);
      } else if (robotsRefused) {
        // Said on the robots select in the screen's own words, not the server's.
        setRobotsRefusal(t('directives.problem.robots_invalid'));
      } else {
        setError(err instanceof ApiError ? err.envelope.error.message : tCore('seo.meta.error.save'));
      }
      setBusy(false);
      return false;
    }
    await load(target);
    return true;
  }, [scope, draft, directivesDraft, meta, metaPath, load, tCore, t, ogImageId]);

  /** Back to what is stored: a link followed after Discard must not be asked about again here. */
  const discardDraft = (): void => {
    setDraft(draftOf(meta?.override ?? null));
    setDirectivesDraft(storedDirectives);
    setCanonicalRefusal(null);
    setRobotsRefusal(null);
    setOgImageRefused(false);
    setLoaded((n) => n + 1);
  };
  const guard = useUnsavedChangesGuard({ dirty: dirty && !readOnly, onSave: save, onDiscard: discardDraft });
  const { confirm: confirmLeave } = guard;
  useEffect(() => {
    if (!leaveRef) return undefined;
    leaveRef.current = confirmLeave;
    return (): void => {
      leaveRef.current = null;
    };
  }, [leaveRef, confirmLeave]);

  const inheritScope = useCallback(async (): Promise<void> => {
    const target = scope;
    setBusy(true);
    setError(null);
    setStatus('');
    try {
      await apiClient.delete(`${metaPath}?${scopeQuery(target)}`);
      setStatus(t('metaScope.removed'));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('metaScope.error.remove'));
      setBusy(false);
      setConfirmInherit(false);
      return;
    }
    setConfirmInherit(false);
    await load(target);
  }, [scope, metaPath, load, t]);

  const fieldRows: Array<{ field: keyof MetaOverrideFields; label: string; value: string | null }> = meta
    ? [
        { field: 'title', label: tCore('seo.meta.field.title'), value: meta.resolved.title },
        { field: 'description', label: tCore('seo.meta.field.description'), value: meta.resolved.description },
        { field: 'ogTitle', label: tCore('seo.meta.field.ogTitle'), value: meta.resolved.openGraph.title },
        { field: 'ogDescription', label: tCore('seo.meta.field.ogDescription'), value: meta.resolved.openGraph.description },
        { field: 'ogImageUrl', label: tCore('seo.meta.field.ogImage'), value: meta.resolved.openGraph.image },
      ]
    : [];

  const draftFields: Array<{ field: keyof MetaOverrideFields; label: string; wide?: boolean; type?: string }> = [
    { field: 'title', label: tCore('seo.meta.field.title') },
    { field: 'description', label: tCore('seo.meta.field.description') },
    { field: 'ogTitle', label: tCore('seo.meta.field.ogTitle') },
    { field: 'ogDescription', label: tCore('seo.meta.field.ogDescription') },
    { field: 'ogImageUrl', label: tCore('seo.meta.field.ogImageUrl'), wide: true, type: 'url' },
  ];

  // "Use inherited" removes the whole row, its directives included.
  const fieldList = [
    ...draftFields.map((f) => f.label),
    ...(meta?.directives ? [t('directives.robots.label'), t('directives.canonical.kind.label')] : []),
  ].join(', ');

  const typedLanguage = (
    <Input
      id={languageId}
      className="w-24"
      value={localeText}
      disabled={busy}
      onChange={(e): void => setLocaleText(e.target.value)}
      onBlur={(): void => {
        commitLocaleText();
      }}
      onKeyDown={(e): void => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitLocaleText();
        }
      }}
      placeholder={tCore('seo.meta.field.locale')}
    />
  );

  return (
    <div className="space-y-4">
      <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {refused ? (
          <span className="flex items-center gap-2 text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {t('directives.screen.refused')}
          </span>
        ) : (
          status
        )}
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor={languageId}>{t('metaScope.language')}</Label>
              {mayListChannels ? (
                <LanguageSelect
                  id={languageId}
                  value={scope.locale}
                  disabled={busy}
                  onPick={(locale): void => requestScope({ channelId: '', locale })}
                  onUnserved={linkedLanguage === undefined ? openServed : undefined}
                  onRespell={meta !== null && !busy && !dirty ? respell : undefined}
                  stored={storedLanguages}
                  typed={typedLanguage}
                />
              ) : (
                typedLanguage
              )}
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            aria-busy={busy}
            onClick={(): void => {
              if (commitLocaleText()) return;
              void load(scope);
            }}
          >
            {tCore('seo.meta.load')}
          </Button>
        </div>

      {readOnly ? <p className="text-sm text-muted-foreground">{t('directives.screen.readOnly')}</p> : null}

      {meta ? (
        <>
          <div className="space-y-2">
            <h3 id={effectiveHeadingId} className="text-sm font-semibold">
              {t('metaScope.effectiveHeading')}
            </h3>
            <Table aria-labelledby={effectiveHeadingId}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('metaScope.column.field')}</TableHead>
                  <TableHead>{t('metaScope.column.value')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {fieldRows.map((row) => (
                  <TableRow key={row.field}>
                    <TableHead scope="row" className="w-40">
                      {row.label}
                    </TableHead>
                    <TableCell className={row.field === 'ogImageUrl' ? 'font-mono text-xs' : undefined}>
                      {row.value || '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <h3 className="text-sm font-semibold">{tCore('seo.meta.overrideHeading')}</h3>
          <div className="grid gap-4 md:grid-cols-2">
            {draftFields.map(({ field, label, wide, type }) => (
              <div key={field} className={wide ? 'space-y-1 md:col-span-2' : 'space-y-1'}>
                <Label htmlFor={fieldIds[field]}>{label}</Label>
                <Input
                  id={fieldIds[field]}
                  type={type}
                  value={draft[field] ?? ''}
                  maxLength={SEO_PRODUCT_META_MAX[field]}
                  disabled={readOnly}
                  aria-invalid={field === 'ogImageUrl' && ogImageRefused ? true : undefined}
                  aria-describedby={field === 'ogImageUrl' && ogImageRefused ? ogImageErrorId : undefined}
                  onChange={(e): void => {
                    if (field === 'ogImageUrl') setOgImageRefused(false);
                    setDraft((d) => ({ ...d, [field]: e.target.value || null }));
                  }}
                />
                {field === 'ogImageUrl' && ogImageRefused ? (
                  <p id={ogImageErrorId} role="alert" className="text-xs text-destructive">
                    {t('metaScope.problem.ogImageUrl')}
                  </p>
                ) : null}
              </div>
            ))}
          </div>

          {meta.directives ? (
            <div ref={indexingRef}>
              <IndexingSection
                key={`${entityType}:${entityId}`}
                page={{ entityType, entityId }}
                view={meta.directives}
                draft={directivesDraft}
                onRobots={(robots): void => {
                  setRobotsRefusal(null);
                  setDirectivesDraft((d) => ({ ...d, robots }));
                }}
                onCanonical={(next): void => {
                  setCanonicalRefusal(null);
                  // An unfinished choice (`undefined`) neither overwrites nor clears the stored value.
                  const canonical = next === undefined ? storedDirectives.canonical : next;
                  setDirectivesDraft((d) => ({ ...d, canonical }));
                }}
                refusal={canonicalRefusal}
                robotsError={robotsRefusal}
                channelNames={channelNames}
                readOnly={readOnly}
                unsaved={dirty}
                fieldKey={`${scope.channelId}|${scope.locale}|${storedDirectives.canonical ?? ''}|${loaded}`}
              />
            </div>
          ) : null}

          {readOnly ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" disabled={busy} aria-busy={busy} onClick={(): void => void save()}>
                {busy ? tCore('seo.meta.saving') : tCore('seo.meta.saveOverride')}
              </Button>
              {meta.override ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={(): void => setConfirmInherit(true)}>
                  <RotateCcw size={14} aria-hidden="true" />
                  {t('metaScope.useInherited')}
                </Button>
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {guard.dialog}
      {pendingScope ? (
        <ModalDialog
          title={t('metaScope.discard.title')}
          aria-describedby={discardBodyId}
          dismissOnScrim={false}
          onClose={(): void => setPendingScope(null)}
          footer={
            <>
              <Button type="button" variant="outline" onClick={(): void => setPendingScope(null)}>
                {t('metaScope.discard.cancel')}
              </Button>
              <Button type="button" variant="destructive" onClick={(): void => applyScope(pendingScope)}>
                {t('metaScope.discard.confirm')}
              </Button>
            </>
          }
        >
          <p id={discardBodyId} className="text-sm">
            {t('metaScope.discard.body', { scope: scopeName(scope) })}
          </p>
        </ModalDialog>
      ) : null}

      {confirmInherit ? (
        <ModalDialog
          title={t('metaScope.inherit.title', { scope: scopeName(scope) })}
          aria-describedby={inheritBodyId}
          busy={busy}
          onClose={(): void => setConfirmInherit(false)}
          footer={
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={(): void => setConfirmInherit(false)}>
                {t('metaScope.inherit.cancel')}
              </Button>
              <Button type="button" disabled={busy} aria-busy={busy} onClick={(): void => void inheritScope()}>
                {t('metaScope.useInherited')}
              </Button>
            </>
          }
        >
          <p id={inheritBodyId} className="text-sm">
            {t('metaScope.inherit.body', { scope: scopeName(scope), fields: fieldList })}
          </p>
        </ModalDialog>
      ) : null}
    </div>
  );
}

interface LanguageSelectProps {
  id: string;
  value: string;
  disabled: boolean;
  onPick(locale: string): void;
  /** The channels were read and none has {@link FALLBACK_LOCALE}, which is shown: their first language. */
  onUnserved?: ((first: string) => void) | undefined;
  /** The shown language is not stored and the channels spell it in another letter case: their spelling. */
  onRespell?: ((spelling: string) => void) | undefined;
  /** The languages the page holds an override in. */
  stored: readonly string[];
  /** The free-text field, where the channels' list cannot be read. */
  typed: ReactNode;
}

/** The sales channels' languages, and the one shown even where no channel has it. */
function LanguageSelect({ id, value, disabled, onPick, onUnserved, onRespell, stored, typed }: LanguageSelectProps): ReactNode {
  const t = useTranslation('seo') as Translate;
  const { language } = useTranslationContext();
  const { languages, status } = useChannelLanguages();
  const first = languages[0];
  const served = new Set(languages.map((code) => code.toLowerCase()));
  const unserved = status === 'ready' && value === FALLBACK_LOCALE && !served.has(value.toLowerCase()) ? first : undefined;
  const onUnservedRef = useRef(onUnserved);
  onUnservedRef.current = onUnserved;
  // Once, when the languages are first known: afterwards the fallback language is the operator's choice.
  const opened = useRef(false);
  useEffect(() => {
    if (status !== 'ready' || opened.current) return;
    opened.current = true;
    if (unserved !== undefined) onUnservedRef.current?.(unserved);
  }, [status, unserved]);

  const channelSpelling =
    status === 'ready' && !stored.includes(value) && !languages.includes(value)
      ? languages.find((code) => code.toLowerCase() === value.toLowerCase())
      : undefined;
  useEffect(() => {
    if (channelSpelling !== undefined) onRespell?.(channelSpelling);
  }, [channelSpelling, onRespell]);

  if (status === 'failed') return typed;
  // A stored override is offered under its own spelling, and so is the language shown: the select
  // always names the row that is read, saved and removed.
  const held = [...new Set([...stored, value])].filter((code) => code !== '');
  const offered = [
    ...new Set(
      languages.flatMap((code) => {
        const spellings = held.filter((own) => own.toLowerCase() === code.toLowerCase());
        return spellings.length > 0 ? spellings : [code];
      }),
    ),
  ];
  const nameOf = (code: string): string => {
    const name = contentLanguageName(code, language);
    const twice = [...offered, ...held].some((other) => other !== code && other.toLowerCase() === code.toLowerCase());
    return twice ? `${name} (${code})` : name;
  };
  // A language no channel uses is offered where an override is stored in it, so it can be removed.
  const outside = held.filter((code) => !served.has(code.toLowerCase())).sort();
  return (
    <Select id={id} value={value} disabled={disabled || status === 'loading'} onChange={(e): void => onPick(e.target.value)}>
      {offered.map((code) => (
        <option key={code} value={code}>
          {nameOf(code)}
        </option>
      ))}
      {outside.map((code) => (
        <option key={code} value={code}>
          {status === 'ready' ? t('metaScope.language.unused', { language: nameOf(code) }) : nameOf(code)}
        </option>
      ))}
    </Select>
  );
}

interface IndexingSectionProps {
  page: { entityType: Exclude<SeoEntityType, 'product'>; entityId: string };
  view: DirectivesView;
  draft: DirectivesDraft;
  onRobots(next: SeoPageRobotsToken | null): void;
  onCanonical(next: string | null | undefined): void;
  refusal: string | null;
  /** The message of a refused robots directive, tied to the robots select. */
  robotsError: string | null;
  /** The sales channels' names by id; `null` while they load. */
  channelNames: ReadonlyMap<string, string> | null;
  readOnly: boolean;
  /** The form holds changes not saved: the status list, read from the server, does not show them yet. */
  unsaved: boolean;
  /** Changes with the scope, the stored canonical and every load: the canonical field starts again from the read. */
  fieldKey: string;
}

/**
 * `specs/220-page-robots-canonical/` T040 — the language row's robots directive and canonical page,
 * the noindex warning computed from the values shown (FR-004), and where the canonical applies per
 * channel and language (FR-007), the home page flagged (FR-018). The language row is the only level
 * this screen edits, so the value shown is the value in force.
 */
function IndexingSection({ page, view, draft, onRobots, onCanonical, refusal, robotsError, channelNames, readOnly, unsaved, fieldKey }: IndexingSectionProps): ReactNode {
  const t = useTranslation('seo') as Translate;
  const headingId = useId();
  const statusHeadingId = useId();
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const cmsPages = isPresent('cms') && hasPermission('cms.read');

  // The stored value, as the status is: a change is evaluated once it is saved.
  const canonicalIsPath = canonicalKindOf(view.canonical) === 'path';
  const targetLabel = useStatusTargetLabel(view.status, canonicalIsPath, cmsPages);
  // A canonical with a problem the field already shows is not in force; the warning waits for a valid one.
  const canonicalShown = canonicalFieldProblem(draft.canonical, page) === null ? draft.canonical : null;
  // Each channel chooses its own home page: where it is not this one, the directives do apply.
  const homeChannels = view.status.filter((element) => element.isHome).map((element) => element.channelId);
  const homeNotice =
    homeChannels.length === 0
      ? null
      : homeChannels.length === view.status.length
        ? t('directives.screen.home')
        : channelNames === null
          ? null
          : t('directives.screen.homeOn', { channels: homeChannels.map(channelLabelOf(channelNames, view.status)).join(', ') });

  return (
    <section aria-labelledby={headingId} className="space-y-4 border-t pt-4">
      <div className="space-y-1">
        <h3 id={headingId} className="text-sm font-semibold">
          {t('directives.screen.title')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('directives.screen.hint')}</p>
      </div>
      {homeNotice !== null ? (
        <Alert>
          <House className="h-4 w-4" aria-hidden="true" />
          <AlertDescription>{homeNotice}</AlertDescription>
        </Alert>
      ) : null}
      {/* Stacked: a long choice and its hint are never cut off beside the other field. */}
      <div className="space-y-6">
        <RobotsSelect
          value={draft.robots}
          onChange={onRobots}
          {...(robotsError !== null ? { error: robotsError } : {})}
          disabled={readOnly}
        />
        <CanonicalTargetField
          key={fieldKey}
          page={page}
          value={draft.canonical}
          onChange={onCanonical}
          {...(refusal !== null ? { refusal } : {})}
          cmsPages={cmsPages}
          disabled={readOnly}
        />
      </div>
      <NoindexCanonicalWarning robots={draft.robots} canonical={canonicalShown} />
      <div className="space-y-2">
        <h4 id={statusHeadingId} className="text-sm font-medium">
          {t('directives.status.title')}
        </h4>
        {channelNames === null && view.status.length > 0 ? (
          <DirectiveStatusSkeleton rows={view.status.length} labelledBy={statusHeadingId} />
        ) : (
          <DirectiveStatusList
            status={view.status}
            channelLabel={channelLabelOf(channelNames, view.status)}
            unsaved={unsaved}
            labelledBy={statusHeadingId}
            canonicalIsPath={canonicalIsPath}
            targetLabel={targetLabel}
          />
        )}
      </div>
    </section>
  );
}
