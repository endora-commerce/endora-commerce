import { useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ERROR_CODES, OPEN_QUOTE_REQUEST_STATUSES, type BaseQuoteOnShare, type RelatedQuote } from '@endora-commerce/contracts';
import { BaseQuoteChoice } from './BaseQuoteChoice.js';
import { rfqStatusLabels } from '../lib/labels.js';

/** The chain fields of the admin quote reply (contracts/admin-api.md §5). */
export interface BaseQuoteChainFields {
  readonly id: string;
  readonly version: number;
  readonly status: string;
  readonly sharedWithCustomer?: boolean | undefined;
  readonly baseQuote?: RelatedQuote | null | undefined;
  readonly baseQuoteOutOfReach?: boolean | undefined;
  readonly baseQuoteOnShare?: BaseQuoteOnShare | null | undefined;
  readonly derivedQuotes?: readonly RelatedQuote[] | undefined;
  readonly derivedQuotesOutOfReach?: boolean | undefined;
  /** The history events, for the closure's `supersededByRfqId` (left out when the reader may not open it). */
  readonly events?: ReadonlyArray<{ readonly eventType: string; readonly payload: Record<string, unknown> }> | undefined;
}

/**
 * The quote that replaced a Superseded one, when the reader may open it: the closure event names it
 * only then (admin-api §5), and it is then one of `derivedQuotes`. `null` otherwise, saying nothing.
 */
export function supersedingQuote(quote: BaseQuoteChainFields): RelatedQuote | null {
  if (quote.status !== 'Superseded') return null;
  const closure = [...(quote.events ?? [])].reverse().find((event) => event.eventType === 'superseded');
  const id = closure?.payload['supersededByRfqId'];
  if (typeof id !== 'string') return null;
  return quote.derivedQuotes?.find((related) => related.id === id) ?? null;
}

/** The refusals after which the stored quote has moved on: the screen reads it again first. */
const REREAD_ON = new Set<string>([
  ERROR_CODES.VERSION_CONFLICT,
  ERROR_CODES.RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE,
  ERROR_CODES.RFQ_ALREADY_SHARED,
  ERROR_CODES.RFQ_NOT_QUOTED,
]);

/** Whether the quote has anything in its chain to show. */
export function hasBaseQuoteChain(quote: BaseQuoteChainFields): boolean {
  return (
    (quote.baseQuote ?? null) !== null ||
    quote.baseQuoteOutOfReach === true ||
    (quote.derivedQuotes?.length ?? 0) > 0 ||
    quote.derivedQuotesOutOfReach === true
  );
}

/**
 * `specs/219-quote-base-document/` (FR-011, FR-012, FR-014, FR-053; contracts/ui.md §1, §2) — the
 * quote's place in its base-document chain, in Overview under the parties: the quote it is based on
 * and the quotes based on it, each its number as a real link and its status as text. A related
 * quote the reader may not open is one sentence, never a number or a count. On an unshared draft the
 * choice of what its share does to the base saves on change (`If-Match`); after the share it is text.
 *
 * Refusals are the screen's to say (`onRefused`, in the page alert, with the focus moved there);
 * one after which the stored quote has moved on is said once the screen has read it again.
 */
export function BaseQuotePanel(props: {
  readonly quote: BaseQuoteChainFields;
  readonly statusBadge: (status: string) => ReactNode;
  readonly onSaved: () => Promise<void>;
  readonly onRefused: (message: string, reread: boolean) => Promise<void>;
  readonly disabled?: boolean;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const core = useTranslation('core');
  const headingId = useId();
  const { quote } = props;
  const [saving, setSaving] = useState<BaseQuoteOnShare | null>(null);
  const [saved, setSaved] = useState(false);
  /** A change made while another one saves: sent once that one has answered, on its version. */
  const queued = useRef<BaseQuoteOnShare | null>(null);
  const [shown, setShown] = useState<BaseQuoteOnShare | null>(null);
  if (!hasBaseQuoteChain(quote)) return null;

  const base = quote.baseQuote ?? null;
  const replacedBy = supersedingQuote(quote);
  // The quote that replaced this one is named once, under *Replaced by*.
  const derived = (quote.derivedQuotes ?? []).filter((related) => related.id !== replacedBy?.id);
  const choice = quote.baseQuoteOnShare ?? null;
  const baseClosed = base !== null && !(OPEN_QUOTE_REQUEST_STATUSES as readonly string[]).includes(base.status);
  const shared = quote.sharedWithCustomer !== false;
  // Fix round 3 (owner walk) — a base closed meanwhile (by another derived quote's share, say)
  // leaves nothing to choose, whatever choice the draft still holds.
  const editable = base !== null && !baseClosed && choice !== null && !shared && quote.status === 'Created from admin';
  const closedSentence = (key: string): string =>
    t(key, { id: base?.businessId ?? '', status: rfqStatusLabels.label(core, (base?.status ?? '') as never) });

  const save = async (next: BaseQuoteOnShare, version: number, stored: BaseQuoteOnShare | null): Promise<void> => {
    if (next === stored) {
      setShown(null);
      return;
    }
    setSaving(next);
    setShown(next);
    setSaved(false);
    let answered: { version: number; stored: BaseQuoteOnShare | null } | null = null;
    try {
      const reply = await apiClient.put<{ data?: { version?: number; baseQuoteOnShare?: BaseQuoteOnShare | null } }>(
        `/api/v1/admin/quote-requests/${quote.id}/base-quote-choice`,
        { onShare: next },
        { headers: { 'If-Match': `"${version}"` } },
      );
      answered = { version: reply?.data?.version ?? version + 1, stored: reply?.data?.baseQuoteOnShare ?? next };
      await props.onSaved();
      setSaved(true);
    } catch (error) {
      queued.current = null;
      setShown(null);
      const envelope = error instanceof ApiError ? error.envelope.error : null;
      await props.onRefused(envelope?.message ?? core('rfq.detail.error.load'), envelope !== null && REREAD_ON.has(envelope.code));
    } finally {
      setSaving(null);
    }
    const after = queued.current;
    queued.current = null;
    if (answered !== null && after !== null) await save(after, answered.version, answered.stored);
    else if (answered !== null) setShown(null);
  };
  const change = (next: BaseQuoteOnShare): void => {
    if (saving !== null) {
      // One save at a time; the latest change made meanwhile follows it.
      queued.current = next;
      setShown(next);
      return;
    }
    void save(next, quote.version, choice);
  };

  const relatedLink = (related: RelatedQuote): ReactNode => (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Link
        to={`/quote-requests/${related.id}`}
        className="inline-flex min-h-11 items-center font-medium underline underline-offset-2 sm:min-h-0"
      >
        {related.businessId}
      </Link>
      {props.statusBadge(related.status)}
    </span>
  );

  return (
    <section aria-labelledby={headingId} className="space-y-3 text-sm">
      <h3 id={headingId} className="text-sm font-semibold">
        {t('base.panel.title')}
      </h3>
      {base !== null || quote.baseQuoteOutOfReach === true ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-muted-foreground">{t('base.panel.basedOn')}</span>
          {base !== null ? relatedLink(base) : <span>{t('base.panel.outOfReach')}</span>}
        </div>
      ) : null}
      {replacedBy !== null ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-muted-foreground">{t('base.panel.supersededBy')}</span>
          {relatedLink(replacedBy)}
        </div>
      ) : null}
      {derived.length > 0 || quote.derivedQuotesOutOfReach === true ? (
        <div className="space-y-1">
          <p className="text-muted-foreground">{t('base.panel.derived')}</p>
          {derived.length > 0 ? (
            <ul className="space-y-1">
              {derived.map((related) => (
                <li key={related.id}>{relatedLink(related)}</li>
              ))}
            </ul>
          ) : null}
          {quote.derivedQuotesOutOfReach === true ? <p>{t('base.panel.outOfReach')}</p> : null}
        </div>
      ) : null}
      {editable ? (
        <BaseQuoteChoice
          baseNumber={base.businessId}
          value={shown ?? choice}
          onChange={change}
          busy={saving !== null}
          disabled={props.disabled ?? false}
        />
      ) : base !== null && shared ? (
        // After the share, what it did: the stored choice is its outcome (`close` only when it
        // closed the base; nothing when the base was closed already).
        choice === 'close' ? (
          <p>{t('base.choice.closedByShare', { id: base.businessId })}</p>
        ) : choice === 'keep_open' ? (
          <p>{t('base.choice.keptOpenAtShare', { id: base.businessId })}</p>
        ) : baseClosed ? (
          <p>{closedSentence('base.choice.closedBeforeShare')}</p>
        ) : null
      ) : base !== null && baseClosed ? (
        <p>{closedSentence('base.choice.closed')}</p>
      ) : null}
      {/* Mounted before it has text, so the result is announced (WCAG 4.1.3). */}
      {editable ? (
        <p role="status" className="text-xs text-muted-foreground empty:hidden">
          {saved ? t('base.choice.saved') : null}
        </p>
      ) : null}
    </section>
  );
}
