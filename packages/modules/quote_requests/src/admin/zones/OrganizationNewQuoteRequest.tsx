import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { isUuidShape, type AdminZoneProps } from '@endora-commerce/contracts';
import { apiClient, withReturnTo } from '@endora-commerce/admin-kit/lib';
import { Button, EditorSection, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * *New quote request* on an Organization's Sales tab — the contribution to
 * `organization.detail.sales` (`specs/207-new-quote-entry-points/`, User Story
 * 2; FR-011 – FR-013; research R-07; `contracts/entry-points.md` §4).
 *
 * It opens this module's own create screen with the Organization as the
 * branch — the create screen presets contact and payer from it under its
 * existing rules — and the way back to the Sales tab. It carries no origin.
 *
 * The zone renderer has already decided that `quote_requests` is present and
 * that the reader holds `rfqs:handle` before this chunk is fetched, so nothing
 * here asks either question again.
 *
 * On the way back the panel says the Quote Request was created, naming its
 * number when its detail can be read. The marker in the return address is the
 * panel's own (`quoteRequestCreated`), not a page-wide `created=`, so no other
 * panel of the Sales tab answers it. The status region is mounted empty on
 * every visit and filled after the first paint (WCAG 2.2 SC 4.1.3).
 */

/** The marker this panel puts in its return address. */
const CREATED_PARAM = 'quoteRequestCreated';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The sentences, every key written out in full so the copy check finds each of them. */
function wording(t: Translate) {
  return {
    title: (): string => t('organizationSales.title'),
    description: (): string => t('organizationSales.description'),
    create: (): string => t('organizationSales.create'),
    created: (number: string): string => t('organizationSales.created', { number }),
    createdNoNumber: (): string => t('organizationSales.createdNoNumber'),
    open: (): string => t('organizationSales.open'),
  };
}

/** The Sales tab, marked as the way back from a create. */
function returnAddress(organizationId: string): string {
  return `/organizations/${organizationId}?tab=sales&${CREATED_PARAM}=1`;
}

/** Where *New quote request* leads for this Organization. */
export function newQuoteRequestHref(organizationId: string): string {
  const params = new URLSearchParams({ organizationId, returnTo: returnAddress(organizationId) });
  return `/quote-requests/new?${params.toString()}`;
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

/** The new Quote Request as far as it could be read: its number, or `null` when the read failed. */
type Created = { id: string; number: string | null };

export type OrganizationNewQuoteRequestProps = AdminZoneProps<'organization.detail.sales'>;

export function OrganizationNewQuoteRequest({ organizationId }: OrganizationNewQuoteRequestProps): ReactNode {
  const t = useTranslation('quote_requests');
  const words = wording(t);
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { props: statusProps, show, clear } = useInlineStatus();
  const [created, setCreated] = useState<Created | null>(null);

  const createdId = searchParams.get(CREATED_PARAM) === '1' ? createdDocumentId(location.state) : null;

  useEffect(() => {
    if (createdId === null) {
      setCreated(null);
      return undefined;
    }
    let alive = true;
    apiClient
      .get<{ data: { businessId?: string | null } }>(`/api/v1/admin/quote-requests/${createdId}`)
      .then((response) => {
        if (alive) setCreated({ id: createdId, number: response.data.businessId ?? null });
      })
      .catch(() => {
        // Created all the same: the sentence says so without the number (FR-013).
        if (alive) setCreated({ id: createdId, number: null });
      });
    return (): void => {
      alive = false;
    };
  }, [createdId]);

  const here = `${location.pathname}${location.search}`;
  const createdText = created ? (created.number ? words.created(created.number) : words.createdNoNumber()) : '';
  const openText = words.open();
  const openHref = created ? withReturnTo(`/quote-requests/${created.id}`, here) : '';

  useEffect(() => {
    if (!created) {
      clear();
      return;
    }
    show(
      <>
        {createdText}{' '}
        <Link className="underline" to={openHref}>
          {openText}
        </Link>
      </>,
      'success',
    );
  }, [created, createdText, openText, openHref, show, clear]);

  return (
    <EditorSection
      title={words.title()}
      description={words.description()}
      action={
        <Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
          <Link to={newQuoteRequestHref(organizationId)}>
            <Plus aria-hidden="true" className="size-4" />
            {words.create()}
          </Link>
        </Button>
      }
      // While the status region is empty the section's spacing collapses too,
      // so nothing is left under the description.
      className="mb-4 has-[>[role=status]:empty]:space-y-0"
    >
      {/* Empty, the region takes no room — no blank band under the description —
          yet stays mounted, so the sentence put into it later is announced. */}
      <InlineStatus {...statusProps} className="max-w-md empty:sr-only" />
    </EditorSection>
  );
}

export default OrganizationNewQuoteRequest;
