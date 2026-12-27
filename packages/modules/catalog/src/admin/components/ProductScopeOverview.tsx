import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, CircleSlash, RotateCcw, Trash2 } from 'lucide-react';
import { apiClient, cn, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EditorSection,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { AppLanguageContext, useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { CustomFieldAdminAccess, ScopeRef } from '@endora-commerce/contracts';
import { scopeSaveErrorMessage } from '../lib/product-scopes-api.js';
import {
  describeOverviewField,
  getScopeOverview,
  isTextField,
  orphanDeleteRequest,
  overviewWithoutHidden,
  pickLocalized,
  resetRequestFor,
  sendScopeFieldRequest,
  type OverviewLevel,
  type ScopeFieldRequest,
  type ScopeOverview,
  type ScopeOverviewCell,
  type ScopeOverviewOrphan,
} from '../lib/scope-overview.js';
import { urlKeyErrorMessage } from '../lib/product-url-keys-api.js';

/**
 * Feature 163 (T094; US4, FR-015, FR-041) — the product editor's scope overview: one
 * table of channels × languages (`GET …/scope-overview`).
 *
 * Each override is shown, and reset, **where it lives** (Common Region): a channel value
 * in its row's "whole channel" cell, a language value in the "every channel" row of its
 * column, a channel × language value in its cell — never inside a header cell (D11). A cell also names the channel and language
 * values that win there, without a second reset button for them, so one override never
 * has two controls (Similarity). A reset goes to the field's owning endpoint with `null`
 * for that field only (`lib/scope-overview.ts`) and reloads the table. Owner decision
 * UX-1 = A: a reset of a text value and every orphan delete ask first in a dialog naming
 * the field, the scope and the outcome; any other reset is one click. After a reset
 * focus returns to the overview's heading, since the button went with the value (D11b). A per-language value of the product itself (its German
 * description) is the product's own text, edited on the Details and Attributes tabs,
 * and has no reset here.
 *
 * What the completeness gate would report at a cell (`missing`) is a text marker with an
 * icon — never colour alone. Overrides the resolution ignores (orphans, FR-015) are listed
 * below the table with a delete each. Without `catalog:write` nothing here is actionable.
 */

/**
 * Feature 174 (US12, `contracts/editor-ui.md` §7) — how the map's links reach the editor: a
 * real URL for each scope (and field), activation through the editor's switch guard, and the
 * scope in the editor's words. Absent, the map shows no links.
 */
export interface ScopeMapLinks {
  href(scope: ScopeRef, field?: string): string;
  open(scope: ScopeRef, field?: string): void;
  words(scope: ScopeRef): string;
}

export interface ProductScopeOverviewProps {
  productId: string;
  links?: ScopeMapLinks | undefined;
  /**
   * Issue #1336 (feature 175 FR-036) — the admin access level of a field as the editor applies it:
   * a `hidden` field is left out of the map, a `read` one is shown with no reset and no removal.
   * Absent, every field is `edit`.
   */
  fieldAccess?: ((field: string) => CustomFieldAdminAccess) | undefined;
}

/** A real `<a href>` whose activation runs the editor's guard instead of a page load. */
function ScopeLink({
  links,
  scope,
  field,
  label,
  children,
}: {
  links: ScopeMapLinks;
  scope: ScopeRef;
  field?: string;
  label?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <a
      href={links.href(scope, field)}
      aria-label={label}
      data-own-unsaved-guard=""
      className="text-sm text-primary underline underline-offset-2 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
      onClick={(e): void => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        links.open(scope, field);
      }}
    >
      {children}
    </a>
  );
}

interface AttributeSummary {
  key: string;
  label?: Record<string, string>;
  labelDefault?: string;
}

type Translate = (key: string, params?: Record<string, string>) => string;

export function ProductScopeOverview({ productId, links, fieldAccess }: ProductScopeOverviewProps): ReactNode {
  const t = useTranslation('catalog');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('catalog:write');
  const language = useContext(AppLanguageContext)?.language ?? 'en';
  const sectionId = useId();
  const confirmBodyId = useId();
  /**
   * The map section's heading — where focus goes after a reset. `EditorSection` names it
   * `${id}-title`; it is made programmatically focusable only when it is the target.
   */
  const heading = (): HTMLElement | null => {
    const element = document.getElementById(`${sectionId}-title`);
    element?.setAttribute('tabindex', '-1');
    return element;
  };
  /** Where focus lands when the confirmation closes: the heading after a done action, else the opener. */
  const dialogFinalFocus = useRef<HTMLElement | null>(null);

  const [fetched, setOverview] = useState<ScopeOverview | null>(null);
  const overview = useMemo(
    () => (fetched ? overviewWithoutHidden(fetched, (field) => fieldAccess?.(field) === 'hidden') : null),
    [fetched, fieldAccess],
  );
  /** Whether values that no longer apply exist at a field the map leaves out (issue #1336). */
  const hiddenOrphans = fetched?.orphans.some((orphan) => fieldAccess?.(orphan.field) === 'hidden') ?? false;
  /** A `read` field is shown, never changed from here (issue #1336). */
  const changeable = (field: string): boolean => (fieldAccess?.(field) ?? 'edit') === 'edit';
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [attributes, setAttributes] = useState<AttributeSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  /** A text reset or an orphan delete waiting on the operator's yes (UX-1 = A). */
  const [confirming, setConfirming] = useState<{
    kind: 'reset' | 'delete';
    request: ScopeFieldRequest;
    field: string;
    scope: string;
    /** A reset's source once done: Global for a channel, the channel for a cell (`''` for a delete). */
    parent: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    getScopeOverview(productId)
      .then((data) => {
        if (cancelled) return;
        setOverview(data);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
        setLoading(false);
      });
    return (): void => {
      cancelled = true;
    };
  }, [productId, reloadToken]);

  // Labels only: an attribute that cannot be read is shown by its key.
  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<{ data: AttributeSummary[] }>('/api/v1/admin/catalog/attributes')
      .then((res) => {
        if (!cancelled) setAttributes(Array.isArray(res?.data) ? res.data : []);
      })
      .catch(() => undefined);
    return (): void => {
      cancelled = true;
    };
  }, []);

  const attributeLabel = useCallback(
    (key: string): string | null => {
      const attribute = attributes.find((a) => a.key === key);
      if (!attribute) return null;
      return pickLocalized(attribute.label, language) || attribute.labelDefault || null;
    },
    [attributes, language],
  );

  const channelName = useCallback(
    (channelId: string | null): string => {
      const channel = overview?.channels.find((c) => c.channelId === channelId);
      return channel ? pickLocalized(channel.name, language) : t('productEditor.scopeOverview.unknownChannel');
    },
    [overview, language, t],
  );

  const fieldLabel = useCallback(
    (field: string): string => describeOverviewField(field, t, attributeLabel),
    [t, attributeLabel],
  );

  const run = useCallback(
    async (request: ScopeFieldRequest, doneKey: string): Promise<void> => {
      setBusy(true);
      setActionError(null);
      setStatus('');
      try {
        await sendScopeFieldRequest(productId, request);
        setStatus(t(doneKey));
        setReloadToken((n) => n + 1);
        // D11b — the control unmounts with the value it removed; keep focus in the overview.
        dialogFinalFocus.current = heading();
        dialogFinalFocus.current?.focus();
      } catch (err) {
        setActionError(
          urlKeyErrorMessage(err, t) ??
            scopeSaveErrorMessage(err, channelName, t, 'productEditor.scopeOverview.error.generic'),
        );
      } finally {
        setBusy(false);
        setConfirming(null);
      }
    },
    [productId, t, channelName],
  );

  /** Every reset passes here: a text value asks first (UX-1 = A), anything else is one click. */
  const reset = (request: ScopeFieldRequest | null, field: string, scope: string, parent: string): void => {
    if (!request) return;
    if (isTextField(field)) {
      dialogFinalFocus.current = null;
      setConfirming({ kind: 'reset', request, field, scope, parent });
      return;
    }
    void run(request, 'productEditor.scopeOverview.resetDone');
  };

  const members = useMemo(() => overview?.channels.filter((c) => c.isMember) ?? [], [overview]);

  // Mounted before it carries text so an outcome is announced (WCAG 4.1.3).
  const liveRegion = (
    <p role="status" aria-live="polite" className="m-0 text-xs text-muted-foreground">
      {status}
    </p>
  );

  if (loading) {
    return (
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground" aria-busy="true">
        {t('productEditor.scopeOverview.loading')}
      </p>
    );
  }
  if (loadFailed || !overview) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <span>{t('productEditor.scopeOverview.loadFailed')}</span>{' '}
          <Button
            type="button"
            size="sm"
            className="max-lg:min-h-11"
            variant="outline"
            onClick={(): void => {
              setLoading(true);
              setReloadToken((n) => n + 1);
            }}
          >
            {t('productEditor.scopeOverview.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  /** Sticky row headers keep the channel in view while the languages scroll (D11). */
  const stickyRowHeader = 'sticky left-0 z-[1] bg-card';
  // These cells are top-aligned and hold several lines, so they carry vertical padding of their
  // own — and the row header the same (issue #501).
  const bodyCell = 'px-3 py-2 align-top';

  return (
    // Issue #1490 (UX audit CAT-11): no second "Scope map" heading — the drawer's title (issue #1510,
    // CAT-10: the map is a drawer, no longer a tab) is the `h2` that names it. The map and the
    // values that no longer apply are its two `h3` sections, the editor's one section style; the
    // map's help line is its section's description.
    <div className="space-y-(--section-gap)" aria-busy={busy || undefined}>
      <EditorSection
        as="h3"
        id={sectionId}
        title={t('productEditor.scopeOverview.matrix.title')}
        description={t('productEditor.scopeOverview.help')}
      >
        {!canWrite ? (
          <p className="m-0 text-xs text-muted-foreground">
            {t('productEditor.scopeOverview.readOnly')}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="m-0 text-sm text-destructive">
            {actionError}
          </p>
        ) : null}
        {liveRegion}
        {links ? (
          <p className="m-0">
            <ScopeLink links={links} scope={{ level: 'global' }}>
              {t('productEditor.scopeOverview.editAt', { scope: links.words({ level: 'global' }) })}
            </ScopeLink>
          </p>
        ) : null}

        {members.length === 0 ? (
          <Alert role="note">
            <AlertDescription>{t('productEditor.scopeOverview.noChannels')}</AlertDescription>
          </Alert>
        ) : (
          <div
            role="region"
            tabIndex={0}
            aria-label={t('productEditor.scopeOverview.tableRegion')}
            className="overflow-x-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* The kit's row and cell primitives in a bare `<table>`: the kit `Table` brings its own
                scroll frame, and this region has to be the one that scrolls, since it is the one a
                keyboard user can focus (WCAG 2.1.1). */}
            <table className="w-full text-sm">
              <caption className="sr-only">{t('productEditor.scopeOverview.title')}</caption>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className={stickyRowHeader}>
                    {t('productEditor.scopeOverview.channelColumn')}
                  </TableHead>
                  <TableHead scope="col">{t('productEditor.scopeOverview.wholeChannelColumn')}</TableHead>
                  {overview.languages.map((code) => (
                    <TableHead key={code} scope="col" className="align-top">
                      {/* A language tag in its canonical case (`de-DE`), never upper-cased by a
                          header style (issue #501). Monospace, as on Dictionaries. */}
                      <span className="font-semibold normal-case font-mono">{code}</span>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.channels.map((channel) => {
                  const name = pickLocalized(channel.name, language);
                  const globalName = t('productEditor.scope.global');
                  const rowFields =
                    overview.channelRows.find((r) => r.channelId === channel.channelId)?.overriddenFields ?? [];
                  return (
                    <TableRow key={channel.channelId} className="hover:bg-transparent">
                      <th scope="row" className={cn(stickyRowHeader, bodyCell, 'text-left font-normal')}>
                        <span className="font-semibold">{name}</span>
                        {links && channel.isMember ? (
                          <>
                            <br />
                            <ScopeLink links={links} scope={{ level: 'channel', channelId: channel.channelId }}>
                              {t('productEditor.scopeOverview.editAt', {
                                scope: links.words({ level: 'channel', channelId: channel.channelId }),
                              })}
                            </ScopeLink>
                          </>
                        ) : null}
                        {!channel.isMember ? (
                          <>
                            {' '}
                            <Badge variant="outline">{t('productEditor.scopeOverview.notAMember')}</Badge>
                          </>
                        ) : null}
                      </th>
                      <TableCell className={bodyCell}>
                        {rowFields.length > 0 ? (
                          <FieldList
                            fields={rowFields}
                            fieldLabel={fieldLabel}
                            resetFor={(field): ScopeFieldRequest | null =>
                              canWrite && changeable(field)
                                ? resetRequestFor({ field, level: 'channel', channelId: channel.channelId, languageCode: '' })
                                : null
                            }
                            resetLabel={(field): string =>
                              t('productEditor.scopeOverview.resetAria', {
                                field: fieldLabel(field),
                                scope: name,
                                parent: globalName,
                              })
                            }
                            parent={globalName}
                            busy={busy}
                            onReset={(request, field): void => reset(request, field, name, globalName)}
                            t={t}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">{t('productEditor.scopeOverview.nothingSetChannel')}</span>
                        )}
                      </TableCell>
                      {overview.languages.map((code) => {
                        const cell = overview.cells.find(
                          (c) => c.channelId === channel.channelId && c.languageCode === code,
                        );
                        const offered = channel.isMember && channel.languages.includes(code);
                        const scopeName = `${name} · ${code}`;
                        return (
                          <TableCell key={code} className={bodyCell}>
                            {cell && offered ? (
                              <OverviewCell
                                cell={cell}
                                scopeName={scopeName}
                                channelName={name}
                                links={links}
                                canWrite={canWrite}
                                changeable={changeable}
                                busy={busy}
                                fieldLabel={fieldLabel}
                                onReset={(request, field): void => reset(request, field, scopeName, name)}
                                t={t}
                              />
                            ) : (
                              <span className="text-xs text-muted-foreground">{t('productEditor.scopeOverview.notOffered')}</span>
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </TableBody>
            </table>
          </div>
        )}
      </EditorSection>

      <EditorSection as="h3" title={t('productEditor.scopeOverview.orphans.title')}>
        {overview.orphans.length === 0 ? (
          <p className="m-0 text-xs text-muted-foreground">
            {/* Issue #1336 — the orphans of hidden attributes are left out, not absent: never "none". */}
            {hiddenOrphans
              ? t('productEditor.scopeOverview.orphans.hidden')
              : t('productEditor.scopeOverview.orphans.none')}
          </p>
        ) : (
          <>
            <Alert variant="warning" role="note">
              <AlertDescription>{t('productEditor.scopeOverview.orphans.help')}</AlertDescription>
            </Alert>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {overview.orphans.map((orphan, index) => (
                <OrphanItem
                  key={`${orphan.field}|${orphan.channelId ?? ''}|${orphan.languageCode ?? ''}|${index}`}
                  orphan={orphan}
                  scope={orphanScope(orphan, channelName)}
                  canWrite={canWrite && changeable(orphan.field)}
                  busy={busy}
                  fieldLabel={fieldLabel}
                  onDelete={(request): void => {
                    dialogFinalFocus.current = null;
                    setConfirming({
                      kind: 'delete',
                      request,
                      field: orphan.field,
                      scope: orphanScope(orphan, channelName),
                      parent: '',
                    });
                  }}
                  t={t}
                />
              ))}
            </ul>
          </>
        )}
      </EditorSection>

      {confirming ? (
        <ModalDialog
          title={t(
            confirming.kind === 'reset'
              ? 'productEditor.scopeOverview.confirmReset.title'
              : 'productEditor.scopeOverview.confirmDelete.title',
            { field: fieldLabel(confirming.field), scope: confirming.scope, parent: confirming.parent },
          )}
          aria-describedby={confirmBodyId}
          busy={busy}
          finalFocusRef={dialogFinalFocus}
          onClose={(): void => setConfirming(null)}
          footer={
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={(): void => setConfirming(null)}>
                {t('productEditor.scopeOverview.confirm.cancel')}
              </Button>
              <Button
                type="button"
                variant={confirming.kind === 'delete' ? 'destructive' : 'default'}
                disabled={busy}
                aria-busy={busy}
                onClick={(): void =>
                  void run(
                    confirming.request,
                    confirming.kind === 'reset'
                      ? 'productEditor.scopeOverview.resetDone'
                      : 'productEditor.scopeOverview.orphans.deleted',
                  )
                }
              >
                {t(
                  confirming.kind === 'reset'
                    ? 'productEditor.scopeOverview.reset'
                    : 'productEditor.scopeOverview.orphans.delete',
                  { parent: confirming.parent },
                )}
              </Button>
            </>
          }
        >
          <p id={confirmBodyId} className="text-sm">
            {t(
              confirming.kind === 'reset'
                ? 'productEditor.scopeOverview.confirmReset.body'
                : 'productEditor.scopeOverview.confirmDelete.body',
              { field: fieldLabel(confirming.field), scope: confirming.scope, parent: confirming.parent },
            )}
          </p>
        </ModalDialog>
      ) : null}
    </div>
  );
}

function orphanScope(orphan: ScopeOverviewOrphan, channelName: (id: string | null) => string): string {
  const parts: string[] = [];
  if (orphan.channelId !== null) parts.push(channelName(orphan.channelId));
  if (orphan.languageCode !== null) parts.push(orphan.languageCode);
  return parts.join(' · ');
}

const LEVEL_KEYS: Record<OverviewLevel, string> = {
  channel_language: 'productEditor.scopeOverview.level.here',
  channel: 'productEditor.scopeOverview.level.channel',
};

const STATUS_SOURCE_KEYS: Record<ScopeOverviewCell['statusSource'], string> = {
  channel_language: 'productEditor.scopeOverview.statusSource.channelLanguage',
  channel: 'productEditor.scopeOverview.statusSource.channel',
  global: 'productEditor.scopeOverview.statusSource.global',
};

function OverviewCell({
  cell,
  scopeName,
  channelName,
  links,
  canWrite,
  changeable,
  busy,
  fieldLabel,
  onReset,
  t,
}: {
  cell: ScopeOverviewCell;
  scopeName: string;
  /** A cell's value comes from its channel once reset. */
  channelName: string;
  links?: ScopeMapLinks | undefined;
  canWrite: boolean;
  changeable: (field: string) => boolean;
  busy: boolean;
  fieldLabel: (field: string) => string;
  onReset: (request: ScopeFieldRequest | null, field: string) => void;
  t: Translate;
}): ReactNode {
  const missing = cell.missing ?? [];
  const here: ScopeRef = { level: 'channel_language', channelId: cell.channelId, languageCode: cell.languageCode };
  const hereWords = links?.words(here) ?? scopeName;
  const fieldName = (field: string): ReactNode =>
    links ? (
      <ScopeLink links={links} scope={here} field={field} label={t('productEditor.scopeOverview.editFieldAt', { field: fieldLabel(field), scope: hereWords })}>
        {fieldLabel(field)}
      </ScopeLink>
    ) : (
      fieldLabel(field)
    );
  return (
    <div className="flex flex-col gap-1">
      {links ? (
        <ScopeLink links={links} scope={here}>
          {t('productEditor.scopeOverview.editAt', { scope: hereWords })}
        </ScopeLink>
      ) : null}
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{t(`productEditor.scopeControls.statusValue.${cell.effectiveStatus}`)}</span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {cell.available ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : <CircleSlash className="size-3.5" aria-hidden="true" />}
          {cell.available ? t('productEditor.scopeOverview.live') : t('productEditor.scopeOverview.notLive')}
        </span>
      </span>
      <span className="text-xs text-muted-foreground">
        {t(STATUS_SOURCE_KEYS[cell.statusSource])}
      </span>
      {cell.overriddenFields.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {cell.overriddenFields.map(({ field, level }) => {
            // A channel or language value is reset in its own header, not here.
            const request =
              canWrite && changeable(field) && level === 'channel_language'
                ? resetRequestFor({ field, level, channelId: cell.channelId, languageCode: cell.languageCode })
                : null;
            return (
              <li key={`${field}|${level}`} className="flex items-center gap-1.5">
                <span>
                  {fieldName(field)} <span className="text-xs text-muted-foreground">· {t(LEVEL_KEYS[level])}</span>
                </span>
                {request ? (
                  <ResetButton
                    label={t('productEditor.scopeOverview.resetAria', {
                      field: fieldLabel(field),
                      scope: scopeName,
                      parent: channelName,
                    })}
                    parent={channelName}
                    busy={busy}
                    onClick={(): void => onReset(request, field)}
                    t={t}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {missing.length > 0 ? (
        <p className="m-0 flex items-start gap-1 text-sm">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {t('productEditor.scopeOverview.incomplete', { missing: missing.map((m) => fieldLabel(m)).join(', ') })}
          </span>
        </p>
      ) : null}
    </div>
  );
}

function FieldList({
  fields,
  fieldLabel,
  resetFor,
  resetLabel,
  parent,
  busy,
  onReset,
  t,
}: {
  fields: readonly string[];
  fieldLabel: (field: string) => string;
  resetFor: (field: string) => ScopeFieldRequest | null;
  resetLabel: (field: string) => string;
  parent: string;
  busy: boolean;
  onReset: (request: ScopeFieldRequest | null, field: string) => void;
  t: Translate;
}): ReactNode {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {fields.map((field) => {
        const request = resetFor(field);
        return (
          <li key={field} className="flex items-center gap-2">
            <span>{fieldLabel(field)}</span>
            {request ? (
              <ResetButton
                label={resetLabel(field)}
                parent={parent}
                busy={busy}
                onClick={(): void => onReset(request, field)}
                t={t}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function ResetButton({
  label,
  parent,
  busy,
  onClick,
  t,
}: {
  label: string;
  parent: string;
  busy: boolean;
  onClick: () => void;
  t: Translate;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      className="max-lg:min-h-11"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={onClick}
    >
      <RotateCcw aria-hidden="true" /> {t('productEditor.scopeOverview.reset', { parent })}
    </Button>
  );
}

const ORPHAN_REASON_KEYS: Record<ScopeOverviewOrphan['reason'], string> = {
  not_a_member: 'productEditor.scopeOverview.orphans.reason.notAMember',
  language_not_offered: 'productEditor.scopeOverview.orphans.reason.languageNotOffered',
  attribute_scope_changed: 'productEditor.scopeOverview.orphans.reason.attributeScopeChanged',
};

function OrphanItem({
  orphan,
  scope,
  canWrite,
  busy,
  fieldLabel,
  onDelete,
  t,
}: {
  orphan: ScopeOverviewOrphan;
  scope: string;
  canWrite: boolean;
  busy: boolean;
  fieldLabel: (field: string) => string;
  onDelete: (request: ScopeFieldRequest) => void;
  t: Translate;
}): ReactNode {
  const request = canWrite ? orphanDeleteRequest(orphan) : null;
  const field = fieldLabel(orphan.field);
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span>
        <span className="font-medium">{field}</span> — {scope}:{' '}
        <span className="text-xs text-muted-foreground">{t(ORPHAN_REASON_KEYS[orphan.reason])}</span>
      </span>
      {request ? (
        <Button
          type="button"
          size="sm"
          className="max-lg:min-h-11"
          variant="outline"
          aria-label={t('productEditor.scopeOverview.orphans.deleteAria', { field, scope })}
          disabled={busy}
          onClick={(): void => onDelete(request)}
        >
          <Trash2 aria-hidden="true" /> {t('productEditor.scopeOverview.orphans.delete')}
        </Button>
      ) : null}
    </li>
  );
}
