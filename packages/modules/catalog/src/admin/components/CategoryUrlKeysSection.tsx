import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, RotateCw, TriangleAlert } from 'lucide-react';
import type { ScopedFieldView, ScopedWriteOp } from '@endora-commerce/contracts';
import { formatDate } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, EditorSection, Input } from '@endora-commerce/admin-kit/ui';
import { ImmediateBadge, ScopedField, contentLanguageName, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  GLOBAL_URL_KEY_SCOPE,
  disableFormerSpelling,
  getCategoryUrlKeys,
  urlKeyScopeId,
  type CategoryUrlKeys,
  type StagedUrlKeys,
} from '../lib/category-url-keys.js';

/**
 * Feature 214, US4 (`specs/214-category-url-keys/contracts/admin-api.md` §2, §3a; T041) — the
 * category panel's URL keys below the "URL key" field (the Global key, edited by the panel itself):
 *
 * - what the upgrade changed on this category, with its reason and, for a tie, the warning that
 *   the storefront's order was undefined (ruling OQ-1, review S1). The other category is not named:
 *   the record does not keep it (architect ruling, 2026-12-20);
 * - the read-only "Former spellings (upgrade)" list — each old spelling, where it leads on every
 *   channel and when it changed — whose *Disable* applies at once, outside the Save (ruling OQ-5);
 * - a collapsed "Different address per sales channel or language" section: a `ScopedField` per
 *   sales channel (Channel key) and per channel language (Channel × language key), each with the
 *   address in effect there and where its key comes from, and the keys of languages a channel no
 *   longer offers ("No longer applies"), which can be removed.
 *
 * Every key edit is staged through `onStage` into the panel's draft and written by the panel's one
 * Save (`channelUrlKeys` on the `PATCH`); the section writes no key itself. Refusals arrive in
 * `errors`, by scope, and open the section. Without `catalog:write` everything is read-only.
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
}

type Phase = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; data: CategoryUrlKeys };

/** The key grammar, as the browser checks it before the Save (`categoryUrlKeySchema`). */
const KEY_PATTERN = '[a-z0-9]+(-[a-z0-9]+)*';
const KEY_MAX = 160;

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

export function CategoryUrlKeysSection({ categoryId, globalKey, canWrite, staged, onStage, errors }: CategoryUrlKeysSectionProps): ReactNode {
  const t = useTranslation('catalog');
  const { language, tPlural } = useTranslationContext();
  const sectionId = useId();
  const bodyId = `${sectionId}-body`;
  const [state, setState] = useState<Phase>({ phase: 'loading' });
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');
  const { confirm, confirmDialog } = useConfirmDialog();

  const load = useCallback(async (): Promise<void> => {
    setState({ phase: 'loading' });
    try {
      setState({ phase: 'ready', data: await getCategoryUrlKeys(categoryId) });
    } catch {
      setState({ phase: 'failed' });
    }
  }, [categoryId]);

  useEffect(() => {
    void load();
  }, [load]);

  // A refusal names a cell inside the section: open it so the cell's message is on screen.
  const refusedCells = Object.keys(errors).filter((scopeId) => scopeId !== GLOBAL_URL_KEY_SCOPE).length;
  useEffect(() => {
    if (refusedCells > 0) setOpen(true);
  }, [refusedCells, errors]);

  const data = state.phase === 'ready' ? state.data : null;
  // `ScopedField` starts a field over whenever its view changes identity: build the views once per read.
  const blocks = useMemo(() => (data === null ? [] : channelBlocks(data, globalKey)), [data, globalKey]);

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
    await load();
    document.getElementById(sectionId)?.focus();
  };

  const ownCount = data?.channelKeys.length ?? 0;
  const title = t('categories.urlKeys.title');

  if (data === null) {
    return (
      <EditorSection id={sectionId} as="h3" title={title} tabIndex={-1} className="outline-none">
        {state.phase === 'loading' ? (
          <p aria-busy="true" className="text-sm text-muted-foreground">
            {t('categories.urlKeys.loading')}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span role="alert" className="text-destructive">
              {t('categories.urlKeys.error.load')}
            </span>
            <Button type="button" variant="outline" size="sm" className="max-lg:min-h-11" onClick={(): void => void load()}>
              <RotateCw size={14} aria-hidden="true" /> {t('categories.urlKeys.retry')}
            </Button>
          </div>
        )}
      </EditorSection>
    );
  }

  const formerSpellings = data.upgradeRenames.filter((rename) => rename.legacyRedirect);
  const channelCode = (channelId: string): string =>
    data.effective.find((entry) => entry.channelId === channelId)?.channelCode ?? channelId;

  return (
    <>
      {data.upgradeRenames.map((rename) => (
        <Alert key={rename.id} variant={rename.tie ? 'warning' : 'default'} className="space-y-1">
          {rename.tie ? <TriangleAlert className="size-4" aria-hidden="true" /> : null}
          <AlertDescription className="space-y-1">
            <p className="font-medium">{t('categories.urlKeys.upgrade.notice', { old: rename.oldSlug, new: rename.newSlug })}</p>
            <p>{t(`categories.urlKeys.upgrade.reason.${rename.reason}`)}</p>
            {rename.tie ? <p>{t('categories.urlKeys.upgrade.tie')}</p> : null}
          </AlertDescription>
        </Alert>
      ))}

      {formerSpellings.length > 0 ? (
        <EditorSection
          as="h4"
          divider={false}
          title={t('categories.urlKeys.former.title')}
          description={t('categories.urlKeys.former.description')}
          action={canWrite ? <ImmediateBadge /> : undefined}
        >
          <ul className="space-y-2">
            {formerSpellings.map((rename) => (
              <li key={rename.id} className="space-y-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{rename.oldSlug}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('categories.urlKeys.former.changedOn', { date: formatDate(rename.renamedAt, language) })}
                  </span>
                  {canWrite ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ml-auto max-lg:min-h-11"
                      aria-label={t('categories.urlKeys.former.disableFor', { old: rename.oldSlug })}
                      onClick={(): void => void disable(rename.id, rename.oldSlug)}
                    >
                      {t('categories.urlKeys.former.disable')}
                    </Button>
                  ) : null}
                </div>
                <ul className="space-y-0.5 pl-4 text-xs text-muted-foreground">
                  {rename.legacyRedirectPaths.map((target) => (
                    <li key={target.channelId} className="font-mono">
                      {t('categories.urlKeys.former.leadsTo', { channel: channelCode(target.channelId), path: target.path })}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </EditorSection>
      ) : null}

      <EditorSection
        id={sectionId}
        as="h3"
        tabIndex={-1}
        className="outline-none"
        title={
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            className="inline-flex items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11"
            onClick={(): void => setOpen((value) => !value)}
          >
            {open ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
            <span>{title}</span>
            <span className="text-xs font-normal text-muted-foreground">
              ({ownCount === 0 ? t('categories.urlKeys.ownNone') : tPlural('catalog', 'categories.urlKeys.ownCount', ownCount)})
            </span>
          </button>
        }
      >
        <p role="status" className="sr-only">
          {status}
        </p>
        {open ? (
          <div id={bodyId} className="space-y-4">
            <p className="text-xs text-muted-foreground">
              {canWrite ? t('categories.urlKeys.description') : t('categories.urlKeys.readOnly')}
            </p>
            {blocks.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('categories.urlKeys.noChannels')}</p>
            ) : (
              blocks.map((channel) => (
                <fieldset key={channel.channelId} className="space-y-3 rounded-md border p-3">
                  <legend className="px-1 font-mono text-sm font-medium">{channel.channelCode}</legend>
                  <div className="grid grid-cols-1 gap-y-1">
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
                      renderControl={(control): ReactNode => (
                        <KeyInput name={`urlKey:${channel.scopeId}`} {...control} />
                      )}
                    />
                  </div>
                  {channel.languages.map((cell) => {
                    const name = languageName(cell.languageCode);
                    return (
                      <div key={cell.scopeId} role="group" aria-label={name} className="grid grid-cols-1 gap-y-1">
                        <ScopedField<string>
                          id={`${sectionId}-${cell.scopeId}`}
                          label={name}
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
                              <span className="font-mono">{t('categories.urlKeys.address', { path: cell.path })}</span>
                              <Badge variant={cell.source === 'channel_language' ? 'outline' : 'secondary'}>
                                {t(`categories.urlKeys.source.${cell.source}`)}
                              </Badge>
                            </span>
                          }
                          error={errors[cell.scopeId]}
                          renderControl={(control): ReactNode => <KeyInput name={`urlKey:${cell.scopeId}`} {...control} />}
                        />
                      </div>
                    );
                  })}
                  {channel.orphans.map((orphan) => {
                    const name = languageName(orphan.languageCode);
                    const removing = staged[orphan.scopeId] !== undefined;
                    return (
                      <div key={orphan.scopeId} role="group" aria-label={name} className="space-y-1 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{name}</span>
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
                        {errors[orphan.scopeId] ? (
                          <p className="inline-flex items-center gap-1 text-xs text-destructive">
                            <TriangleAlert className="size-3" aria-hidden="true" />
                            <span>{errors[orphan.scopeId]}</span>
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </fieldset>
              ))
            )}
          </div>
        ) : null}
      </EditorSection>
      {confirmDialog}
    </>
  );
}

/** One key cell's input: lower-cased as typed, the key grammar checked by the browser before the Save. */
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
      maxLength={KEY_MAX}
      pattern={KEY_PATTERN}
      spellCheck={false}
      autoComplete="off"
      onChange={(event): void => onChange(event.target.value.toLowerCase())}
    />
  );
}
