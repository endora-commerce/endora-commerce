import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Loader2, RotateCw, TriangleAlert, Undo2 } from 'lucide-react';
import { CATEGORY_URL_KEY_MAX, slugify, type ScopedFieldView, type ScopedWriteOp } from '@endora-commerce/contracts';
import { formatDate } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, EditorSection, Input } from '@endora-commerce/admin-kit/ui';
import {
  ImmediateBadge,
  ScopedField,
  adminLanguageToLocale,
  contentLanguageName,
  pickCategoryDisplayName,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  GLOBAL_URL_KEY_SCOPE,
  disableFormerSpelling,
  formerSpellingUndoRefusal,
  getCategoryUrlKeys,
  undoDisableFormerSpelling,
  urlKeyScopeId,
  type CategoryUrlKeys,
  type StagedUrlKeys,
} from '../lib/category-url-keys.js';

/**
 * Feature 214, US4 (`specs/214-category-url-keys/contracts/admin-api.md` §2, §3a; T041, T042) — the
 * category panel's URL keys below the "URL key" field (the Global key, edited by the panel itself):
 *
 * - what the upgrade changed on this category, with its reason and, for a tie, the warning that
 *   the storefront's order was undefined, naming the other category (ruling OQ-1, review S1; US3
 *   scenario 4, coordinator ruling Q1 of 2026-12-21) with a link that opens it where the host can
 *   (`onOpenCategory`); once it was deleted the warning says so, and a record without it keeps
 *   the unnamed warning;
 * - the read-only "Former spellings (upgrade)" list — each old spelling, where it leads on every
 *   channel and when it changed — whose *Disable* applies at once, outside the Save (ruling OQ-5);
 *   a disabled one stays listed, marked off, with an *Undo* that makes it redirect again, also at
 *   once (FR-030). The Undo is busy while it runs; a failure is said beside its row and in the
 *   section's polite status region; after it, focus lands on the row's *Disable*;
 * - a collapsed "Different address per sales channel or language" section: a `ScopedField` per
 *   sales channel (Channel key) and per channel language (Channel × language key), each with the
 *   address in effect there and where its key comes from, and the keys of languages a channel no
 *   longer offers ("No longer applies"), which can be removed.
 *
 * Every key edit is staged through `onStage` into the panel's draft and written by the panel's one
 * Save (`channelUrlKeys` on the `PATCH`); the section writes no key itself. Refusals arrive in
 * `errors`, by scope, and open the section. Without `catalog:write` everything is read-only. A new
 * `reloadKey` (the panel bumps it after its write) reads the keys again, keeping the section on
 * screen while it does.
 */
export interface CategoryUrlKeysSectionProps {
  categoryId: string;
  /** The Global key as the panel holds it — what an inheriting Channel key shows. */
  globalKey: string;
  canWrite: boolean;
  staged: StagedUrlKeys;
  /** `undefined` unstages. */
  onStage(scopeId: string, op: ScopedWriteOp<string> | undefined): void;
  /** The last Save's refusals by scope id (`urlKeyFieldErrors`). */
  errors: Readonly<Record<string, string>>;
  /** Changed by the panel after it wrote the category: the keys are read again. */
  reloadKey?: number;
  /** Opens another category in the panel — the tie warning's link; without it the name is plain text. */
  onOpenCategory?(categoryId: string): void;
}

type Phase =
  | { phase: 'loading' }
  | { phase: 'failed'; retrying: boolean }
  | { phase: 'ready'; categoryId: string; data: CategoryUrlKeys; refreshing: boolean };

/** The key grammar, as the browser checks it before the Save (`categoryUrlKeySchema`). */
const KEY_PATTERN = '[a-z0-9]+(-[a-z0-9]+)*';

interface LanguageCell {
  languageCode: string;
  scopeId: string;
  view: ScopedFieldView<string>;
  path: string;
  source: CategoryUrlKeys['effective'][number]['source'];
}

interface ChannelBlock {
  channelId: string;
  channelCode: string;
  scopeId: string;
  view: ScopedFieldView<string>;
  languages: LanguageCell[];
  orphans: Array<{ languageCode: string; key: string; scopeId: string }>;
}

const LEVELS: ScopedFieldView<string>['levels'] = ['G', 'C', 'CL'];

/** The read as one block per channel (channel order of `effective`: by code), views memoised by the caller. */
function channelBlocks(data: CategoryUrlKeys, globalKey: string): ChannelBlock[] {
  const blocks = new Map<string, ChannelBlock>();
  const ownKey = (channelId: string, languageCode: string | null): string | undefined =>
    data.channelKeys.find((row) => row.channelId === channelId && row.languageCode === languageCode && row.applies)?.key;
  const block = (channelId: string, channelCode: string): ChannelBlock => {
    let found = blocks.get(channelId);
    if (!found) {
      const own = ownKey(channelId, null);
      found = {
        channelId,
        channelCode,
        scopeId: urlKeyScopeId(channelId, null),
        view: {
          value: own ?? globalKey,
          source: own === undefined ? 'inherited_global' : 'set',
          ...(own === undefined ? {} : { ownValue: own }),
          inheritedValue: { value: globalKey, level: 'G' },
          levels: LEVELS,
          supportedHere: true,
          required: false,
        },
        languages: [],
        orphans: [],
      };
      blocks.set(channelId, found);
    }
    return found;
  };
  for (const entry of data.effective) {
    const target = block(entry.channelId, entry.channelCode);
    const own = ownKey(entry.channelId, entry.languageCode);
    const channelOwn = ownKey(entry.channelId, null);
    target.languages.push({
      languageCode: entry.languageCode,
      scopeId: urlKeyScopeId(entry.channelId, entry.languageCode),
      path: entry.path,
      source: entry.source,
      view: {
        value: own ?? channelOwn ?? globalKey,
        source: own !== undefined ? 'set' : channelOwn !== undefined ? 'inherited_channel' : 'inherited_global',
        ...(own === undefined ? {} : { ownValue: own }),
        inheritedValue: channelOwn !== undefined ? { value: channelOwn, level: 'C' } : { value: globalKey, level: 'G' },
        levels: LEVELS,
        supportedHere: true,
        required: false,
      },
    });
  }
  for (const row of data.channelKeys) {
    if (row.applies || row.languageCode === null) continue;
    // A channel the read lists no language for still shows its orphaned keys, under its id.
    const target = blocks.get(row.channelId) ?? block(row.channelId, row.channelId);
    target.orphans.push({ languageCode: row.languageCode, key: row.key, scopeId: urlKeyScopeId(row.channelId, row.languageCode) });
  }
  return [...blocks.values()];
}

/**
 * The tie warning of one upgrade rename (ruling OQ-1, review S1): names the other category and links
 * it when the host can open it (US3 scenario 4, coordinator ruling Q1 of 2026-12-21); says it was
 * deleted once it is gone; and, for a record without the other category, keeps the unnamed warning.
 */
function TieWarning({
  rename,
  onOpenCategory,
}: {
  rename: CategoryUrlKeys['upgradeRenames'][number];
  onOpenCategory: ((categoryId: string) => void) | undefined;
}): ReactNode {
  const t = useTranslation('catalog');
  const { language } = useTranslationContext();
  const tieWith = rename.tieWith ?? null;
  if (tieWith === null) return <p>{t('categories.urlKeys.upgrade.tie')}</p>;
  if (tieWith.category === null) return <p>{t('categories.urlKeys.upgrade.tieDeleted')}</p>;
  const name = pickCategoryDisplayName(tieWith.category.name, tieWith.category.slug, adminLanguageToLocale(language));
  return (
    <>
      <p>{t('categories.urlKeys.upgrade.tieWith', { name })}</p>
      {onOpenCategory ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto px-0 max-lg:min-h-11"
          data-tie-open=""
          onClick={(): void => onOpenCategory(tieWith.categoryId)}
        >
          {t('categories.urlKeys.upgrade.tieOpen', { name })}
        </Button>
      ) : null}
    </>
  );
}

export function CategoryUrlKeysSection({
  categoryId,
  globalKey,
  canWrite,
  staged,
  onStage,
  errors,
  reloadKey = 0,
  onOpenCategory,
}: CategoryUrlKeysSectionProps): ReactNode {
  const t = useTranslation('catalog');
  const { language, tPlural } = useTranslationContext();
  const sectionId = useId();
  const formerId = `${sectionId}-former`;
  const bodyId = `${sectionId}-body`;
  const [state, setState] = useState<Phase>({ phase: 'loading' });
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');
  // FR-030 — the former spelling whose undo is running, and the last failed undo's message by row.
  const [undoing, setUndoing] = useState<string | null>(null);
  const [undoErrors, setUndoErrors] = useState<Readonly<Record<string, string>>>({});
  const { confirm, confirmDialog } = useConfirmDialog();
  const stateRef = useRef(state);
  stateRef.current = state;

  // The first read shows the loading line; a later one keeps what is on screen and marks it busy,
  // so the section, its focus and its status region stay mounted (T042).
  const load = useCallback(async (): Promise<void> => {
    const current = stateRef.current;
    if (current.phase === 'ready' && current.categoryId === categoryId) setState({ ...current, refreshing: true });
    else if (current.phase === 'failed') setState({ phase: 'failed', retrying: true });
    else setState({ phase: 'loading' });
    try {
      const data = await getCategoryUrlKeys(categoryId);
      setState({ phase: 'ready', categoryId, data, refreshing: false });
    } catch {
      setState({ phase: 'failed', retrying: false });
    }
  }, [categoryId]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // A refusal names a cell inside the section: open it so the cell's message is on screen.
  const refusedCells = Object.keys(errors).filter((scopeId) => scopeId !== GLOBAL_URL_KEY_SCOPE).length;
  useEffect(() => {
    if (refusedCells > 0) setOpen(true);
  }, [refusedCells, errors]);

  // Another category's read is never shown, not even while this one's is on its way.
  const data = state.phase === 'ready' && state.categoryId === categoryId ? state.data : null;
  // `ScopedField` starts a field over whenever its view changes identity: build the views once per read.
  const blocks = useMemo(() => (data === null ? [] : channelBlocks(data, globalKey)), [data, globalKey]);

  // What takes the focus once the list has been read again and drawn: the first of these controls
  // that is there, else the list's heading, else the section.
  const focusAfterRead = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const selectors = focusAfterRead.current;
    if (selectors === null || state.phase === 'loading' || (state.phase === 'ready' && state.refreshing)) return;
    if (state.phase === 'failed' && state.retrying) return;
    focusAfterRead.current = null;
    const former = document.getElementById(formerId);
    const next = selectors.map((selector) => former?.querySelector<HTMLElement>(selector)).find((control) => control);
    (next ?? former ?? document.getElementById(sectionId))?.focus();
  }, [state, formerId, sectionId]);

  const languageName = (code: string): string => contentLanguageName(code, language);

  const stage = (scopeId: string, view: ScopedFieldView<string>, op: ScopedWriteOp<string> | undefined): void => {
    // Emptying a cell that has no own key changes nothing: it already uses the key above.
    if (op?.op === 'empty' && view.source !== 'set') onStage(scopeId, undefined);
    else onStage(scopeId, op);
  };

  const disable = async (renameId: string, oldSlug: string): Promise<void> => {
    setStatus('');
    const ok = await confirm({
      title: t('categories.urlKeys.former.disableTitle'),
      message: t('categories.urlKeys.former.disableBody', { old: oldSlug }),
      confirmLabel: t('categories.urlKeys.former.disableConfirm'),
      destructive: true,
      action: () => disableFormerSpelling(categoryId, renameId),
      describeError: () => t('categories.urlKeys.former.error.disable'),
    });
    if (!ok) return;
    setStatus(t('categories.urlKeys.former.disabled'));
    // The row's Disable is gone: its Undo (FR-030), else the next row's Disable.
    focusAfterRead.current = [`button[data-former-undo="${renameId}"]`, 'button[data-former-disable]'];
    await load();
  };

  // FR-030 — undo a disable: no confirmation (it restores what was there), busy while it runs.
  const undo = async (renameId: string): Promise<void> => {
    if (undoing !== null) return;
    setStatus('');
    setUndoing(renameId);
    setUndoErrors(({ [renameId]: _dropped, ...rest }) => rest);
    try {
      await undoDisableFormerSpelling(categoryId, renameId);
    } catch (err) {
      const refusal = formerSpellingUndoRefusal(err);
      const message =
        refusal === 'changed'
          ? t('categories.urlKeys.former.error.undoConflict')
          : refusal === 'gone'
            ? t('categories.urlKeys.former.error.undoGone')
            : t('categories.urlKeys.former.error.undo');
      setUndoErrors((current) => ({ ...current, [renameId]: message }));
      setStatus(message);
      setUndoing(null);
      // A refusal means the list is stale: show the row as it is now.
      if (refusal !== null) await load();
      return;
    }
    setUndoing(null);
    setStatus(t('categories.urlKeys.former.restored'));
    // The row's Undo is gone: its Disable.
    focusAfterRead.current = [`button[data-former-disable="${renameId}"]`];
    await load();
  };

  const ownCount = data?.channelKeys.length ?? 0;
  const title = t('categories.urlKeys.title');
  const busy = state.phase === 'loading' || (state.phase === 'ready' && state.refreshing);

  const disclosure = (
    <button
      type="button"
      aria-expanded={data !== null && open}
      {...(data !== null && open ? { 'aria-controls': bodyId } : {})}
      aria-disabled={data === null || undefined}
      className="inline-flex items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default max-lg:min-h-11"
      onClick={(): void => {
        if (data !== null) setOpen((value) => !value);
      }}
    >
      {open && data !== null ? (
        <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span>{title}</span>
      {data !== null ? (
        <span className="text-xs font-normal text-muted-foreground">
          ({ownCount === 0 ? t('categories.urlKeys.ownNone') : tPlural('catalog', 'categories.urlKeys.ownCount', ownCount)})
        </span>
      ) : null}
    </button>
  );

  // A spelling that redirects, and one an operator disabled that can still be undone (FR-030).
  const formerSpellings = data?.upgradeRenames.filter((rename) => rename.legacyRedirect || rename.legacyRedirectUndoable === true) ?? [];
  const channelCode = (channelId: string): string =>
    data?.effective.find((entry) => entry.channelId === channelId)?.channelCode ?? channelId;
  // A staged edit of a cell, or of the Channel key above it, makes the last read's source stale:
  // the field's own "Unsaved" badge speaks for it until the Save.
  const sourceStale = (channelScopeId: string, cellScopeId: string): boolean =>
    staged[cellScopeId] !== undefined || staged[channelScopeId] !== undefined;

  return (
    <>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {status}
      </p>

      {data?.upgradeRenames.map((rename) => (
        <Alert key={rename.id} variant={rename.tie ? 'warning' : 'default'}>
          {rename.tie ? <TriangleAlert className="size-4" aria-hidden="true" /> : null}
          <AlertDescription className="space-y-1">
            <p className="font-medium">{t('categories.urlKeys.upgrade.notice', { old: rename.oldSlug, new: rename.newSlug })}</p>
            <p>{t(`categories.urlKeys.upgrade.reason.${rename.reason}`)}</p>
            {rename.tie ? <TieWarning rename={rename} onOpenCategory={onOpenCategory} /> : null}
          </AlertDescription>
        </Alert>
      ))}

      {formerSpellings.length > 0 ? (
        <EditorSection
          id={formerId}
          as="h3"
          tabIndex={-1}
          className="outline-none"
          title={t('categories.urlKeys.former.title')}
          description={t('categories.urlKeys.former.description')}
          action={canWrite ? <ImmediateBadge /> : undefined}
          aria-busy={busy || undefined}
        >
          <ul className="space-y-2">
            {formerSpellings.map((rename) => {
              const off = !rename.legacyRedirect;
              const running = undoing === rename.id;
              const undoError = undoErrors[rename.id];
              const undoErrorId = `${formerId}-${rename.id}-undo-error`;
              return (
                <li key={rename.id} className="space-y-1 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={off ? 'font-mono text-muted-foreground' : 'font-mono'}>{rename.oldSlug}</span>
                    {off ? <Badge variant="secondary">{t('categories.urlKeys.former.off')}</Badge> : null}
                    <span className="text-xs text-muted-foreground">
                      {t('categories.urlKeys.former.changedOn', { date: formatDate(rename.renamedAt, language) })}
                    </span>
                    {off && rename.legacyRedirectDisabledAt ? (
                      <span className="text-xs text-muted-foreground">
                        {t('categories.urlKeys.former.disabledOn', { date: formatDate(rename.legacyRedirectDisabledAt, language) })}
                      </span>
                    ) : null}
                    {canWrite && off ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="ml-auto max-lg:min-h-11"
                        data-former-undo={rename.id}
                        disabled={running}
                        aria-busy={running || undefined}
                        aria-label={t('categories.urlKeys.former.undoFor', { old: rename.oldSlug })}
                        aria-describedby={undoError ? undoErrorId : undefined}
                        onClick={(): void => void undo(rename.id)}
                      >
                        {running ? (
                          <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                        ) : (
                          <Undo2 className="size-4" aria-hidden="true" />
                        )}
                        {running ? t('categories.urlKeys.former.undoing') : t('categories.urlKeys.former.undo')}
                      </Button>
                    ) : null}
                    {canWrite && !off ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto max-lg:min-h-11"
                        data-former-disable={rename.id}
                        aria-label={t('categories.urlKeys.former.disableFor', { old: rename.oldSlug })}
                        onClick={(): void => void disable(rename.id, rename.oldSlug)}
                      >
                        {t('categories.urlKeys.former.disable')}
                      </Button>
                    ) : null}
                  </div>
                  {undoError && off ? (
                    <p id={undoErrorId} className="inline-flex items-center gap-1 text-xs text-destructive">
                      <TriangleAlert className="size-3" aria-hidden="true" />
                      <span>{undoError}</span>
                    </p>
                  ) : null}
                  {off ? null : (
                    <ul className="space-y-0.5 pl-4 text-xs text-muted-foreground">
                      {rename.legacyRedirectPaths.map((target) => (
                        <li key={target.channelId} className="font-mono">
                          {t('categories.urlKeys.former.leadsTo', { channel: channelCode(target.channelId), path: target.path })}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </EditorSection>
      ) : null}

      <EditorSection
        id={sectionId}
        as="h3"
        tabIndex={-1}
        className="outline-none"
        title={disclosure}
        aria-busy={busy || undefined}
      >
        {state.phase === 'loading' || (state.phase === 'ready' && data === null) ? (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">{t('categories.urlKeys.loading')}</p>
            <div className="h-5 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" aria-hidden="true" />
          </div>
        ) : null}
        {state.phase === 'failed' ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span role="alert" className="text-destructive">
              {t('categories.urlKeys.error.load')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-lg:min-h-11"
              aria-busy={state.retrying || undefined}
              aria-disabled={state.retrying || undefined}
              onClick={(): void => {
                if (!state.retrying) void load();
              }}
            >
              <RotateCw size={14} aria-hidden="true" /> {t('categories.urlKeys.retry')}
            </Button>
          </div>
        ) : null}
        {data !== null && open ? (
          <div id={bodyId} className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {canWrite ? t('categories.urlKeys.description') : t('categories.urlKeys.readOnly')}
            </p>
            {blocks.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('categories.urlKeys.noChannels')}</p>
            ) : (
              <div className="divide-y">
                {blocks.map((channel) => (
                  <fieldset key={channel.channelId} className="space-y-3 py-3 first:pt-0 last:pb-0">
                    <legend className="float-left mb-2 w-full font-mono text-sm font-medium">{channel.channelCode}</legend>
                    <div className="clear-left grid grid-cols-1 gap-y-1">
                      <ScopedField<string>
                        id={`${sectionId}-${channel.scopeId}`}
                        label={t('categories.urlKeys.channelKey')}
                        fieldPath={`urlKeys.${channel.scopeId}`}
                        view={channel.view}
                        scope={{ level: 'channel', channelId: channel.channelId }}
                        scopeLabel={channel.channelCode}
                        parentScopeLabel={t('categories.urlKeys.parent.global')}
                        staged={staged[channel.scopeId]}
                        onStage={(op): void => stage(channel.scopeId, channel.view, op)}
                        readOnly={!canWrite}
                        emptyMeaning={t('categories.urlKeys.emptyMeaning')}
                        note={t('categories.urlKeys.channelHint', { channel: channel.channelCode })}
                        error={errors[channel.scopeId]}
                        renderControl={(control): ReactNode => <KeyInput name={`urlKey:${channel.scopeId}`} {...control} />}
                      />
                      {channel.languages.map((cell) => {
                        const name = languageName(cell.languageCode);
                        return (
                          <ScopedField<string>
                            key={cell.scopeId}
                            id={`${sectionId}-${cell.scopeId}`}
                            label={t('categories.urlKeys.languageKey', { language: name })}
                            fieldPath={`urlKeys.${cell.scopeId}`}
                            view={cell.view}
                            scope={{ level: 'channel_language', channelId: channel.channelId, languageCode: cell.languageCode }}
                            scopeLabel={name}
                            parentScopeLabel={t('categories.urlKeys.parent.channel', { channel: channel.channelCode })}
                            staged={staged[cell.scopeId]}
                            onStage={(op): void => stage(cell.scopeId, cell.view, op)}
                            readOnly={!canWrite}
                            emptyMeaning={t('categories.urlKeys.emptyMeaning')}
                            note={
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <span className="font-mono break-all">{t('categories.urlKeys.address', { path: cell.path })}</span>
                                {sourceStale(channel.scopeId, cell.scopeId) ? null : (
                                  <Badge variant={cell.source === 'channel_language' ? 'outline' : 'secondary'}>
                                    {t(`categories.urlKeys.source.${cell.source}`)}
                                  </Badge>
                                )}
                              </span>
                            }
                            error={errors[cell.scopeId]}
                            renderControl={(control): ReactNode => <KeyInput name={`urlKey:${cell.scopeId}`} {...control} />}
                          />
                        );
                      })}
                    </div>
                    {channel.orphans.map((orphan) => {
                      const name = languageName(orphan.languageCode);
                      const removing = staged[orphan.scopeId] !== undefined;
                      const errorId = `${sectionId}-${orphan.scopeId}-error`;
                      const error = errors[orphan.scopeId];
                      return (
                        <div key={orphan.scopeId} role="group" aria-label={name} className="space-y-1 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{t('categories.urlKeys.languageKey', { language: name })}</span>
                            <Badge variant="warning">{t('categories.urlKeys.orphan.badge')}</Badge>
                            <span className={removing ? 'font-mono line-through' : 'font-mono'}>{orphan.key}</span>
                            {canWrite ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="ml-auto max-lg:min-h-11"
                                aria-label={
                                  removing
                                    ? t('categories.urlKeys.orphan.keepFor', { key: orphan.key })
                                    : t('categories.urlKeys.orphan.removeFor', { key: orphan.key })
                                }
                                aria-describedby={error ? errorId : undefined}
                                onClick={(): void => onStage(orphan.scopeId, removing ? undefined : { op: 'inherit' })}
                              >
                                {removing ? t('categories.urlKeys.orphan.keep') : t('categories.urlKeys.orphan.remove')}
                              </Button>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {removing
                              ? t('categories.urlKeys.orphan.staged')
                              : t('categories.urlKeys.orphan.hint', { channel: channel.channelCode, language: name })}
                          </p>
                          {error ? (
                            <p id={errorId} className="inline-flex items-center gap-1 text-xs text-destructive">
                              <TriangleAlert className="size-3" aria-hidden="true" />
                              <span>{error}</span>
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </fieldset>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </EditorSection>
      {confirmDialog}
    </>
  );
}

/**
 * One key cell's input: lower-cased as typed, and on leaving the field made into a key with the
 * same `slugify` the upgrade used (spaces, `_` and diacritics become hyphens and letters), so the
 * browser's grammar check before the Save rarely has anything to say (T042, Postel).
 */
function KeyInput({
  name,
  value,
  readOnly,
  onChange,
  inputProps,
}: {
  name: string;
  value: string | null;
  readOnly: boolean;
  onChange(value: string | null): void;
  inputProps: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined };
}): ReactNode {
  return (
    <Input
      {...inputProps}
      name={name}
      className="font-mono"
      value={value ?? ''}
      readOnly={readOnly}
      maxLength={CATEGORY_URL_KEY_MAX}
      pattern={KEY_PATTERN}
      spellCheck={false}
      autoComplete="off"
      onChange={(event): void => onChange(event.target.value.toLowerCase())}
      onBlur={(): void => {
        if (readOnly || value === null || value === '') return;
        const key = slugify(value, { maxLength: CATEGORY_URL_KEY_MAX });
        if (key !== '' && key !== value) onChange(key);
      }}
    />
  );
}
