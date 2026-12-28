import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ImmediateBadge, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import type {
  ChannelMemberEntityType,
  EntityMembershipListResponse,
  UrlKeyTakenDetails,
  SalesChannelListResponse,
  SalesChannelSummary,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, useAdminName } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EditorSection,
  type EditorSectionHeading,
  InlineStatus,
  Select,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { DefaultChannelBadge } from './DefaultChannelBadge.js';
import { joinRefusalDetails, ProductChannelKeyForm } from './ProductChannelKeyForm.js';

/**
 * The channels an entity belongs to, editable from the entity's own editor
 * (feature 005 / T065).
 *
 * Loads the entity's current channels and the platform's full channel list in
 * parallel on mount. The Add control offers only channels the entity is not
 * already in; Remove tries `fallbackToDefault: false` first and, on
 * `ENTITY_WOULD_HAVE_ZERO_CHANNELS`, asks the operator whether to rebind to the
 * system default — or, when the only channel is that default, says to add another first. The mutation goes through the centralised
 * `/api/v1/admin/sales-channels/:code/:entityType/:entityId` routes, so an
 * entity editor never needs membership endpoints of its own.
 *
 * ## Why the calls are rebuilt rather than the client moved (feature 091, P7a)
 *
 * `catalog`'s product editor imported this file by path — one of the three
 * admin keys in `backend/scripts/ledgers/cross-module-imports/catalog.ts`. It
 * lives in this module's package now and reaches that screen as a
 * `product.editor.channels` contribution. Its four reads and writes are HTTP
 * paths whose payload types are already `@endora-commerce/contracts`', so they
 * are rebuilt from the published `apiClient` here (P2's exit) rather than
 * dragging that module's admin API client along, which at the time would have
 * been a package reaching back into the admin application. Batch 14 moved the
 * client into this package as `../api/sales-channels-client.ts`; this file goes
 * on building its own requests, because a zone contribution rendered inside
 * another module's screen has no business carrying a client whose only other
 * readers are two screens it never renders with.
 *
 * **P7b deleted the copy.** One stood at
 * `admin/src/modules/sales_channels/components/` for the length of P7a, serving
 * `organizations`' detail screen; that screen is a zone mount now, nothing
 * imported the file, and it is gone. Nothing in this estate compares two copies
 * of one component, so the retiring condition was written here rather than left
 * to be remembered.
 *
 * `DefaultChannelBadge` beside it is the other half of that copy and **went
 * the same way in batch 14**, which is what the note that stood here said would
 * happen: this module's own two screens moved into this package, they import the
 * sibling file, and the `admin/src` copy is deleted.
 *
 * The `entityId` guard below is unreachable under a zone — all three mounts
 * have an id before they mount — and stays as the component's own contract.
 *
 * **A section, not a card** (issue #1488, UX audit CAT-06): its one mount is
 * the product editor's Channels tab, inside the editor's card. It is the tab's
 * section — its heading carries "Applies immediately", because adding and
 * removing a channel are writes of their own — and its channels are rows
 * divided by a rule, not a bordered box each.
 *
 * **A second mount, the category editor** (issue #2680): `description`, `rowNote`,
 * `confirmAdd` and `emptyText` let that mount explain how a channel's category assignments
 * decide what it shows, warn under a channel the category is still hidden on, ask before the
 * first assignment restricts a channel, and say what a category in no channel shows. The
 * product mount passes none of them. Part 3b added `confirmRemove`, asked before the category
 * mount removes a channel's only assigned category, and `headingLevel`, an `h3` there, where the
 * section sits inside the editor panel's titled card; the product tab keeps the default `h2`.
 *
 * Each *Remove* is named by its channel ("Remove from retail"), so a list of them reads apart
 * to a screen reader (WCAG 2.4.6).
 *
 * "Applies immediately" is the section's `action`, right-aligned beside the heading as on the
 * category editor's main image, not part of the heading's text. The picker and *Add* share a
 * flex row in which the picker shrinks and *Add* does not, so *Add* keeps its width in a
 * narrow editor panel.
 *
 * **A refused product** (issue #3268): where another product has its URL key on the channel, the
 * refusal opens {@link ProductChannelKeyForm}, which sets a key there and repeats the add (or the
 * move to the default channel).
 *
 * After every add or remove the result is announced in a polite live region, and focus moves to
 * the list, so it is not left on a button that was disabled while the write ran (WCAG 4.1.3,
 * 2.4.3).
 */

export interface EntityChannelMembershipProps {
  entityType: ChannelMemberEntityType;
  entityId: string | null | undefined;
  /** When set, called after every successful add / remove / fallback so the parent can refetch. */
  onChanged?: () => void;
  /**
   * Shows the channels only: no picker, no *Add*, no *Remove* and no "Applies immediately"
   * badge, for an operator the server would refuse (issue #1644). The mount decides, because
   * which permission writes an entity's membership is the entity editor's to say.
   */
  readOnly?: boolean;
  /** Rendered under the section heading. */
  description?: ReactNode;
  /** Rendered under a channel's row; `null` or `undefined` renders nothing. */
  rowNote?: (channel: SalesChannelSummary) => ReactNode;
  /** Asked before a channel is added; `false` cancels the add and nothing is written. */
  confirmAdd?: (channel: SalesChannelSummary) => Promise<boolean>;
  /** Asked before a channel is removed; `false` cancels the remove and nothing is written. */
  confirmRemove?: (channel: SalesChannelSummary) => Promise<boolean>;
  /** The section heading's level; `h2` unless the mount sits under a titled card or section. */
  headingLevel?: EditorSectionHeading;
  /** Shown when the entity is in no channel, instead of the generic text. */
  emptyText?: ReactNode;
}

const BASE = '/api/v1/admin/sales-channels';

export function EntityChannelMembership({
  entityType,
  entityId,
  onChanged,
  readOnly = false,
  description,
  rowNote,
  confirmAdd,
  confirmRemove,
  headingLevel,
  emptyText,
}: EntityChannelMembershipProps): ReactNode {
  const t = useTranslation('sales_channels');
  const adminName = useAdminName();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [channels, setChannels] = useState<SalesChannelSummary[]>([]);
  const [allChannels, setAllChannels] = useState<SalesChannelSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerCode, setPickerCode] = useState<string>('');
  // A product refused by a channel, and the write to repeat once it has its own key there.
  const [keyNeeded, setKeyNeeded] = useState<{
    message: string;
    details: UrlKeyTakenDetails;
    submitLabel: string;
    repeat: () => Promise<void>;
  } | null>(null);
  const announcement = useInlineStatus();
  const listRef = useRef<HTMLUListElement | null>(null);
  const pickerRef = useRef<HTMLSelectElement | null>(null);
  // Set by a successful write; the effect below moves focus once the list has re-rendered.
  const [focusAfterWrite, setFocusAfterWrite] = useState(false);
  // True while the list holds the focus a write gave it, which draws its ring (cleared on blur).
  const [listFocusedByWrite, setListFocusedByWrite] = useState(false);

  /** `quiet` keeps the list mounted while it reloads, so focus has somewhere to go after a write. */
  const refresh = useCallback(async (quiet = false): Promise<void> => {
    if (!entityId) return;
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const [forEntity, all] = await Promise.all([
        apiClient.get<EntityMembershipListResponse>(
          `${BASE}/by-entity/${entityType}/${encodeURIComponent(entityId)}`,
        ),
        apiClient.get<SalesChannelListResponse>(`${BASE}?activeOnly=true`),
      ]);
      setChannels(forEntity.channels);
      setAllChannels(all.items);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.envelope.error.message : t('membership.error.load'),
      );
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!focusAfterWrite || busy) return;
    setFocusAfterWrite(false);
    if (listRef.current) {
      listRef.current.focus();
      setListFocusedByWrite(true);
    } else {
      pickerRef.current?.focus();
    }
  }, [focusAfterWrite, busy, channels]);

  const candidates = useMemo(
    () => allChannels.filter((c) => !channels.some((m) => m.id === c.id)),
    [allChannels, channels],
  );

  /** Opens the key form for a product refused because of its URL key; `false` for any other error. */
  const askForKey = useCallback(
    (err: unknown, submitLabel: string, repeat: () => Promise<void>): boolean => {
      if (entityType !== 'product' || !(err instanceof ApiError)) return false;
      const { code, message, details } = err.envelope.error;
      const refusal = joinRefusalDetails(code, details);
      if (refusal === null) return false;
      setKeyNeeded({ message, details: refusal, submitLabel, repeat });
      return true;
    },
    [entityType],
  );

  const handleAdd = useCallback(async (): Promise<void> => {
    if (!entityId || !pickerCode) return;
    const code = pickerCode;
    const target = candidates.find((c) => c.code === code);
    // Asked before the controls are disabled, so the question hands focus back to Add.
    if (confirmAdd && target && !(await confirmAdd(target))) return;
    const add = async (): Promise<void> => {
      await apiClient.put(
        `${BASE}/${encodeURIComponent(code)}/${entityType}/${encodeURIComponent(entityId)}`,
        {},
      );
      setPickerCode('');
      setKeyNeeded(null);
      await refresh(true);
      announcement.show(t('membership.announce.added', { code }));
      setFocusAfterWrite(true);
      onChanged?.();
    };
    setBusy(true);
    setError(null);
    setKeyNeeded(null);
    try {
      await add();
    } catch (err) {
      if (askForKey(err, t('membership.key.setAndAdd'), add)) return;
      setError(err instanceof ApiError ? err.envelope.error.message : t('membership.error.add'));
    } finally {
      setBusy(false);
    }
  }, [pickerCode, candidates, confirmAdd, entityType, entityId, refresh, onChanged, announcement, askForKey, t]);

  const handleRemove = useCallback(
    async (code: string): Promise<void> => {
      if (!entityId) return;
      const target = channels.find((c) => c.code === code);
      // Asked before the controls are disabled, so the question hands focus back to Remove.
      if (confirmRemove && target && !(await confirmRemove(target))) return;
      const path = `${BASE}/${encodeURIComponent(code)}/${entityType}/${encodeURIComponent(entityId)}`;
      const finish = async (): Promise<void> => {
        setKeyNeeded(null);
        await refresh(true);
        announcement.show(t('membership.announce.removed', { code }));
        setFocusAfterWrite(true);
        onChanged?.();
      };
      const move = async (): Promise<void> => {
        await apiClient.delete(`${path}?fallbackToDefault=true`);
        await finish();
      };
      setBusy(true);
      setError(null);
      setKeyNeeded(null);
      try {
        try {
          await apiClient.delete(path);
        } catch (err) {
          if (
            err instanceof ApiError &&
            err.envelope.error.code === 'ENTITY_WOULD_HAVE_ZERO_CHANNELS'
          ) {
            // Moving to the system default from the system default changes nothing.
            if (target?.systemDefault) {
              setError(t('membership.error.onlyDefault'));
              return;
            }
            const rebind = await confirm({
              message: (
                <>
                  <p>{err.envelope.error.message}</p>
                  <p className="mt-2">{t('membership.rebindConfirm')}</p>
                </>
              ),
              confirmLabel: t('membership.action.rebind'),
            });
            if (rebind) await move();
            return;
          } else {
            throw err;
          }
        }
        await finish();
      } catch (err) {
        if (askForKey(err, t('membership.key.setAndMove'), move)) return;
        setError(err instanceof ApiError ? err.envelope.error.message : t('membership.error.remove'));
      } finally {
        setBusy(false);
      }
    },
    [entityType, entityId, channels, confirmRemove, refresh, onChanged, confirm, announcement, askForKey, t],
  );

  if (!entityId) return null;

  return (
    <EditorSection
      title={t('membership.title')}
      {...(headingLevel ? { as: headingLevel } : {})}
      action={readOnly ? null : <ImmediateBadge />}
    >
      {description ? <div className="mb-4 text-sm text-muted-foreground">{description}</div> : null}
      {/* Mounted before it has text, so the first announcement is read (WCAG 4.1.3). */}
      <InlineStatus visuallyHidden {...announcement.props} />
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {loading ? (
        <p className="text-sm text-muted-foreground">{t('membership.loading')}</p>
      ) : (
        <>
          {channels.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {emptyText ?? t('membership.empty')}
            </p>
          ) : (
            <ul
              ref={listRef}
              tabIndex={-1}
              aria-label={t('membership.title')}
              // Focused by script after a write, where browsers need not match `:focus-visible`:
              // the ring follows that focus through `data-focused-by-write` until the list loses
              // it, and is not drawn when a pointer click inside the list focuses it.
              data-focused-by-write={listFocusedByWrite ? '' : undefined}
              onBlur={() => setListFocusedByWrite(false)}
              className={
                'divide-y divide-border rounded-sm outline-none ring-offset-2 ring-offset-background ' +
                'focus-visible:ring-2 focus-visible:ring-ring ' +
                'data-[focused-by-write]:ring-2 data-[focused-by-write]:ring-ring'
              }
            >
              {channels.map((c) => {
                const note = rowNote?.(c);
                return (
                  <li key={c.id} className="py-2 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs">{c.code}</span>
                        <DefaultChannelBadge systemDefault={c.systemDefault} />
                        {!c.active && (
                          <Badge variant="outline" className="text-[10px]">
                            {t('status.inactive')}
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {adminName(c.name, '')}
                        </span>
                      </span>
                      {readOnly ? null : (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          aria-label={t('membership.action.removeFrom', { code: c.code })}
                          onClick={() => void handleRemove(c.code)}
                        >
                          {t('membership.action.remove')}
                        </Button>
                      )}
                    </div>
                    {note ? <div className="mt-1">{note}</div> : null}
                  </li>
                );
              })}
            </ul>
          )}
          {!readOnly && candidates.length > 0 && (
            <div className="mt-4 flex gap-2">
              <Select
                ref={pickerRef}
                className="min-w-0 flex-1"
                value={pickerCode}
                onChange={(e) => setPickerCode(e.target.value)}
                disabled={busy}
              >
                <option value="">{t('membership.action.pickChannel')}</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code}
                    {c.systemDefault ? t('membership.defaultSuffix') : ''}
                  </option>
                ))}
              </Select>
              <Button
                variant="outline"
                className="shrink-0"
                onClick={() => void handleAdd()}
                disabled={busy || !pickerCode}
              >
                {t('membership.action.add')}
              </Button>
            </div>
          )}
        </>
      )}
      {keyNeeded ? (
        <div className="mt-4">
          <ProductChannelKeyForm
            productId={entityId}
            message={keyNeeded.message}
            details={keyNeeded.details}
            submitLabel={keyNeeded.submitLabel}
            onKeySet={keyNeeded.repeat}
            onCancel={() => {
              setKeyNeeded(null);
              pickerRef.current?.focus();
            }}
          />
        </div>
      ) : null}
      {confirmDialog}
    </EditorSection>
  );
}
