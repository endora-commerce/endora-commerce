import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { isUuidShape, type ProjectDetail, type ProjectLink } from '@endora-commerce/contracts';
import { withReturnTo } from '@endora-commerce/admin-kit/lib';
import { Button, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { CREATED_PARAM, CREATED_QUOTE_REQUEST, newQuoteRequestHref } from '../lib/quote-request-origin.js';

/**
 * *New quote request* on a Project (`specs/207-new-quote-entry-points/`, User
 * Story 1; FR-001, FR-005, FR-008; research R-04).
 *
 * **This module builds a link; the owner's screen does the creating.** The
 * button opens `quote_requests`' create screen with this Project as the
 * `origin`, which that module hands on, unread, to this module's subscriber —
 * where the origin is checked and the link written. Who sees the button is
 * the caller's to decide: exactly who sees the Quote Request picker beside it.
 *
 * The pattern is crm's `CreateFromOpportunity.tsx`, copied rather than
 * imported: no module reaches into another's admin.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The sentences, every key written out in full so the copy check finds each of them. */
function wording(t: Translate) {
  return {
    create: (): string => t('links.quote.create'),
    linking: (): string => t('links.quote.linking'),
    linked: (number: string): string => t('links.quote.linked', { number }),
    notLinked: (): string => t('links.quote.notLinked'),
    open: (): string => t('links.quote.open'),
  };
}

export interface NewQuoteRequestButtonProps {
  project: Pick<ProjectDetail, 'id' | 'organizations'>;
}

/** "New quote request" — a link to the create screen, styled as a button. */
export function NewQuoteRequestButton({ project }: NewQuoteRequestButtonProps): ReactNode {
  const t = useTranslation('projects');
  return (
    <Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
      <Link to={newQuoteRequestHref(project)}>
        <Plus aria-hidden="true" className="size-4" />
        {wording(t).create()}
      </Link>
    </Button>
  );
}

/** The id the create screen hands back in the navigation state. */
function createdDocumentId(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null;
  const created = (state as { createdDocument?: unknown }).createdDocument;
  if (typeof created !== 'object' || created === null) return null;
  const id = (created as { id?: unknown }).id;
  // Interpolated into an API path and an href below: a UUID or nothing.
  return typeof id === 'string' && isUuidShape(id) ? id : null;
}

/**
 * How long to keep looking for the link, in milliseconds between reads — crm's
 * `LINK_WAIT_PAUSES`. Today the link is written before the create replies, so
 * the first read finds it; the pauses cover a slower path without a mechanism
 * of their own.
 */
const LINK_WAIT_PAUSES = [300, 700, 1500, 3000] as const;

export interface CreatedQuoteRequestNoticeProps {
  /** The Project's Quote Request links, as last read. */
  links: readonly ProjectLink[];
  /** Read the links again; resolves once the new read is on screen. */
  reload: () => Promise<void>;
  /** Told once, when the new Quote Request is found linked — the Project's count of links changed. */
  onLinked?: () => void;
  /** Whether the reader may open a Quote Request (`rfqs:read` or `rfqs:handle`); without it the notice offers no link to one. */
  canOpen?: boolean;
}

/**
 * What the Quote Requests group says to somebody who has just come back from
 * creating a Quote Request: that it is being linked, then that it is — or, if
 * the link never comes (an Organization the Project does not have was chosen,
 * say), that it was created and where it is.
 *
 * Says nothing on any other visit: it speaks only when the return address
 * carries this module's marker **and** the create screen handed an id over.
 * The region is mounted on every visit, empty, and the sentence is put into it
 * after the first paint (WCAG 2.2 SC 4.1.3).
 */
export function CreatedQuoteRequestNotice({
  links,
  reload,
  onLinked,
  canOpen = true,
}: CreatedQuoteRequestNoticeProps): ReactNode {
  const t = useTranslation('projects');
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const told = useRef(false);
  const { props: statusProps, show, clear } = useInlineStatus();
  const words = wording(t);

  const createdId = searchParams.get(CREATED_PARAM) === CREATED_QUOTE_REQUEST ? createdDocumentId(location.state) : null;
  const link = createdId ? links.find((item) => item.kind === 'quote_request' && item.recordId === createdId) : undefined;
  const waiting = createdId !== null && link === undefined && attempt < LINK_WAIT_PAUSES.length;

  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      void reload().finally(() => setAttempt((previous) => previous + 1));
    }, LINK_WAIT_PAUSES[attempt]);
    return (): void => clearTimeout(timer);
  }, [waiting, attempt, reload]);

  const found = link !== undefined;
  useEffect(() => {
    if (!found || told.current) return;
    told.current = true;
    onLinked?.();
  }, [found, onLinked]);

  // Which sentence is due; the region learns it after it is on screen.
  const phase: 'none' | 'linked' | 'waiting' | 'notLinked' =
    createdId === null ? 'none' : link ? 'linked' : waiting ? 'waiting' : 'notLinked';
  const linkedText = link ? words.linked(link.number ?? t('links.unavailable')) : '';
  const linkingText = words.linking();
  const notLinkedText = words.notLinked();
  const openText = words.open();
  const here = `${location.pathname}${location.search}`;
  const quoteRequestHref = createdId && canOpen ? withReturnTo(`/quote-requests/${createdId}`, here) : '';

  useEffect(() => {
    if (phase === 'none') clear();
    else if (phase === 'linked') show(linkedText, 'success');
    else if (phase === 'waiting') show(linkingText, 'info');
    else {
      // The Quote Request exists but this Project does not list it: a partial result.
      show(
        quoteRequestHref ? (
          <>
            {notLinkedText}{' '}
            <Link className="underline" to={quoteRequestHref}>
              {openText}
            </Link>
          </>
        ) : (
          notLinkedText
        ),
        'warning',
      );
    }
  }, [phase, linkedText, linkingText, notLinkedText, openText, quoteRequestHref, show, clear]);

  // Empty, the region takes no room (no blank line where nothing is said) yet
  // stays mounted, so the sentence put into it later is announced.
  return <InlineStatus {...statusProps} className="max-w-md empty:sr-only" />;
}
