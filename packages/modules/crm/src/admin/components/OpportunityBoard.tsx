import { useCallback, useMemo, type ReactNode } from 'react';
import { OpportunityLink } from './OpportunityLink.js';
import { opportunityLinkText } from '../lib/opportunity-address.js';
import { AlertTriangle, Hourglass } from 'lucide-react';
import type {
  OpportunityBoardCardField,
  OpportunityCurrencyTotal,
  OpportunityStatusRef,
  OpportunitySummary,
} from '@endora-commerce/contracts';
import {
  KanbanBoard,
  MoveToMenu,
  type KanbanBoardLabels,
  type KanbanCardRenderState,
} from '@endora-commerce/admin-kit/components';
import { Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { BoardCardFields } from './BoardCardFields.js';
import { StallBadge } from './StallBadge.js';
import { OverdueBadge } from './OverdueBadge.js';
import { errorMessage, moneyLabel } from '../lib/labels.js';

/** One lane as the page holds it: the server's column, plus what the screen knows about it. */
export interface BoardColumnView {
  status: OpportunityStatusRef;
  /** Every Opportunity in the status that matches the filters — not only the cards shown. */
  count: number;
  valueTotals: OpportunityCurrencyTotal[];
  /**
   * `specs/224-crm-stalled-opportunities/` FR-033 — how many of the lane's Opportunities that
   * match the filters are stalled; absent for a status without an idle threshold.
   */
  stalledCount?: number | undefined;
  items: OpportunitySummary[];
  hasMore: boolean;
  /** The lane's own read: on its way, there, or failed. */
  state: 'ready' | 'loading' | 'error';
  /** The "show more" read of this lane. */
  more: 'idle' | 'loading' | 'error';
}

export interface OpportunityBoardProps {
  columns: readonly BoardColumnView[];
  /** The fields a card shows under its title, in order (User Story 19). */
  cardFields: readonly OpportunityBoardCardField[];
  /** The statuses the workflow allows from `statusCode`, in board order. */
  targetsOf: (statusCode: string) => readonly OpportunityStatusRef[];
  /** The stage a quote's share sets, which its card cannot be moved to by hand; `null` for none. */
  quoteSharedStatusCode: string | null;
  /** `crm:write` — without it the board is read-only: no handle, no menu. */
  canWrite: boolean;
  /** Cards whose move is in flight. */
  movingIds: ReadonlySet<string>;
  /** Per card: how many linked Orders did not follow its last move on this visit. */
  refusedOrders: ReadonlyMap<string, number>;
  /** A filter is applied — an empty lane then says "nothing matches", not "nothing here". */
  filtered: boolean;
  /**
   * Move a card. Resolves once the server has applied it; **rejects** when it
   * was refused, after the page has put the card back and shown the reason.
   * `via` says which of the two ways asked: a drag is announced by the board
   * itself, a move from the menu is the page's to announce.
   */
  onMove: (item: OpportunitySummary, toStatusCode: string, via: 'drag' | 'menu') => Promise<void>;
  /**
   * A quote's card was dropped on a closing stage, which the board refuses without asking the
   * server: the page shows `reason` as it shows a refused move.
   */
  onQuoteStageRefused: (item: OpportunitySummary, to: OpportunityStatusRef, reason: string) => void;
  onShowMore: (statusCode: string) => void;
}

const columnId = (column: BoardColumnView): string => column.status.code;
const itemId = (item: OpportunitySummary): string => item.id;

/**
 * The Opportunity board (`specs/143-crm-sales-opportunities/`, User Story 7 —
 * FR-051): the workflow's statuses as lanes, Opportunities as cards.
 *
 * Built on `KanbanBoard` from `@endora-commerce/admin-kit/components`; this
 * file names no drag-and-drop library. What it adds is CRM's meaning:
 *
 *  - **which lanes accept a card** — `canDrop` is the workflow's transitions
 *    from the card's status, so a lane the workflow does not allow is marked
 *    as refusing while the card is lifted and a drop on it calls nothing;
 *  - **what a drop does** — the page's `onMove`, which is the transition
 *    endpoint. Its promise is handed to the primitive as it is: a rejection is
 *    the primitive's signal to put the card back, and it is spoken with the
 *    server's reason;
 *  - **the non-drag way** — every card carries a "Move to…" menu listing the
 *    same lanes `canDrop` accepts (WCAG 2.2 SC 2.5.7).
 */
export function OpportunityBoard(props: OpportunityBoardProps): ReactNode {
  const {
    columns,
    cardFields,
    targetsOf,
    quoteSharedStatusCode,
    canWrite,
    movingIds,
    refusedOrders,
    filtered,
    onMove,
    onQuoteStageRefused,
    onShowMore,
  } = props;
  const { language } = useTranslationContext();
  const t = useTranslation('crm');
  /**
   * `specs/209-quote-led-crm/` FR-045 — why a quote's card may not be moved to `status` by hand, or
   * `null`: the quote's progress sets the closing stages and its share the shared one. The server
   * refuses such a move anyway; the board neither offers nor accepts the drop.
   */
  const quoteSets = useCallback((item: OpportunitySummary, status: OpportunityStatusRef): string | null => {
    if (item.quoteRequest === undefined) return null;
    if (status.kind !== 'open') return t('errors.CRM_QUOTE_LED_MANAGED.closing_stage');
    return status.code === quoteSharedStatusCode ? t('errors.CRM_QUOTE_LED_MANAGED.shared_stage') : null;
  }, [t, quoteSharedStatusCode]);
  const movesOf = (item: OpportunitySummary): readonly OpportunityStatusRef[] =>
    item.quoteRequest !== undefined && item.status.kind !== 'open'
      ? []
      : targetsOf(item.status.code).filter((target) => quoteSets(item, target) === null);

  /** What the card is called, here and in what the board announces about it. */
  const nameOf = useCallback((item: OpportunitySummary): string => opportunityLinkText(item, item.title, t), [t]);

  const itemsByColumn = useMemo(
    () => Object.fromEntries(columns.map((column) => [column.status.code, column.items])),
    [columns],
  );

  const labels = useMemo<KanbanBoardLabels<OpportunitySummary, BoardColumnView>>(
    () => ({
      board: t('board.label'),
      column: (column) => t('board.column.label', { status: column.status.name }),
      dragHandle: (item) => t('board.drag.handle', { title: nameOf(item) }),
      dragHandleRoleDescription: t('board.drag.role'),
      instructions: t('board.drag.instructions'),
      pickedUp: (item, from) =>
        t('board.announce.pickedUp', { title: nameOf(item), status: from.status.name }),
      over: (item, column, allowed) => {
        const reason = allowed ? null : quoteSets(item, column.status);
        return reason !== null
          ? t('board.announce.overQuoteClosing', { title: nameOf(item), status: column.status.name, reason })
          : t(allowed ? 'board.announce.overAllowed' : 'board.announce.overRefused', {
              title: nameOf(item),
              status: column.status.name,
            });
      },
      dropped: (item, _from, to) =>
        t('board.announce.dropped', { title: nameOf(item), status: to.status.name }),
      refused: (item, from, to) => {
        const reason = quoteSets(item, to.status);
        return reason !== null
          ? t('board.announce.refusedQuoteClosing', { title: nameOf(item), from: from.status.name, reason })
          : t('board.announce.refused', {
              title: nameOf(item),
              from: from.status.name,
              to: to.status.name,
            });
      },
      refusedReason: (item, column) => quoteSets(item, column.status) ?? undefined,
      cancelled: (item, from) =>
        t('board.announce.cancelled', { title: nameOf(item), status: from.status.name }),
      moveFailed: (item, from, _to, error) =>
        t('board.announce.moveFailed', {
          title: nameOf(item),
          status: from.status.name,
          reason: errorMessage(error, t('board.move.error'), t),
        }),
    }),
    [t, quoteSets, nameOf],
  );

  const renderCard = (item: OpportunitySummary, state: KanbanCardRenderState): ReactNode => {
    const targets = canWrite ? movesOf(item) : [];
    const refused = refusedOrders.get(item.id) ?? 0;
    return (
      <div className="space-y-1.5">
        {/* The link is the title's text and no wider: a link never starts a
            drag, so a block-level one would take the whole first row of the
            card away from the pointer. */}
        <p className="break-words text-sm font-medium">
          {/* `specs/209-quote-led-crm/` FR-032, A-4 — a quote's card reads the quote's number and
              opens the quote; a reader who may not open quotes reads the number alone. */}
          <OpportunityLink
            opportunity={item}
            label={item.title}
            className="text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </p>
        <BoardCardFields item={item} fields={cardFields} />
        {item.stall || item.overdue ? (
          <div className="flex flex-wrap gap-1">
            {item.stall ? <StallBadge mark={item.stall} statusName={item.status.name} size="short" /> : null}
            {item.overdue && item.expectedCloseDate ? <OverdueBadge expectedCloseDate={item.expectedCloseDate} /> : null}
          </div>
        ) : null}
        {refused > 0 ? (
          <p className="flex items-start gap-1 text-xs font-medium text-destructive">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>{t('board.card.refusals', { count: refused })}</span>
          </p>
        ) : null}
        {/* Not on the copy that follows the pointer: it is a picture of the card. */}
        {!state.isOverlay && targets.length > 0 ? (
          <MoveToMenu
            title={nameOf(item)}
            targets={targets}
            busy={movingIds.has(item.id) || state.isPending}
            onMove={(statusCode): void => {
              // The page has already shown the reason; nothing is left to handle.
              onMove(item, statusCode, 'menu').catch(() => undefined);
            }}
          />
        ) : null}
      </div>
    );
  };

  return (
    <KanbanBoard<OpportunitySummary, BoardColumnView>
      columns={columns}
      getColumnId={columnId}
      itemsByColumn={itemsByColumn}
      getItemId={itemId}
      disabled={!canWrite}
      canDrop={(item, toColumnId): boolean =>
        canWrite && movesOf(item).some((target) => target.code === toColumnId)
      }
      onMove={(movedId, fromColumnId, toColumnId): Promise<void> | void => {
        const item = itemsByColumn[fromColumnId]?.find((candidate) => candidate.id === movedId);
        return item ? onMove(item, toColumnId, 'drag') : undefined;
      }}
      onRefuse={(refusedId, fromColumnId, toColumnId): void => {
        const item = itemsByColumn[fromColumnId]?.find((candidate) => candidate.id === refusedId);
        const to = columns.find((column) => column.status.code === toColumnId)?.status;
        const reason = item && to ? quoteSets(item, to) : null;
        if (item && to && reason !== null) onQuoteStageRefused(item, to, reason);
      }}
      getColumnState={(column): BoardColumnView['state'] => column.state}
      renderColumnHeader={(column): ReactNode => (
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full border border-black/10"
              style={{ backgroundColor: column.status.color }}
            />
            {column.status.name}
          </h2>
          {column.state === 'ready' ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t('board.column.count', { count: column.count })}
              </p>
              {column.stalledCount ? (
                <p className="flex items-center gap-1 text-xs font-medium text-amber-800">
                  <Hourglass aria-hidden="true" className="size-3.5 shrink-0" />
                  {t('board.column.stalledCount', { count: column.stalledCount })}
                </p>
              ) : null}
              {column.valueTotals.map((total) => (
                <p key={total.currency} className="text-xs font-medium tabular-nums">
                  {moneyLabel(total.total, total.currency, language)}
                </p>
              ))}
            </>
          ) : null}
        </div>
      )}
      renderColumnLoading={(): ReactNode => (
        <p role="status" className="text-xs text-muted-foreground">
          {t('board.column.loading')}
        </p>
      )}
      renderColumnError={(): ReactNode => (
        <p className="text-xs text-destructive">{t('board.column.error')}</p>
      )}
      renderColumnEmpty={(): ReactNode => (
        <p className="text-xs text-muted-foreground">
          {filtered ? t('board.column.emptyFiltered') : t('board.column.empty')}
        </p>
      )}
      renderColumnFooter={(column): ReactNode =>
        column.state === 'ready' && (column.hasMore || column.more !== 'idle') ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {t('board.column.shown', { shown: column.items.length, count: column.count })}
            </p>
            {column.more === 'error' ? (
              <p role="alert" className="text-xs text-destructive">
                {t('board.column.moreError')}
              </p>
            ) : null}
            {column.hasMore ? (
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 w-full sm:min-h-8"
                disabled={column.more === 'loading'}
                aria-busy={column.more === 'loading'}
                aria-label={t('board.column.more', { status: column.status.name })}
                onClick={(): void => onShowMore(column.status.code)}
              >
                {t('board.column.moreAction')}
              </Button>
            ) : null}
          </div>
        ) : null
      }
      renderCard={renderCard}
      labels={labels}
      // Never taller than the window, so fifty cards in one status scroll in
      // their lane and the sideways scroll bar of a wide workflow stays in
      // view; never lower than 28rem, so a short window still shows cards.
      className="max-h-[max(28rem,calc(100dvh-8rem))]"
    />
  );
}
