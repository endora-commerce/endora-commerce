import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import {
  ORGANIZATION_JOIN_REQUEST_STATES,
  type AdminJoinRequestListQuery,
  type AdminJoinRequestView,
  type OrganizationJoinRequestRouting,
} from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import { ListPage, ModalDialog, ResponsiveTable } from '@endora-commerce/admin-kit/components';
import { Badge, Button, EmptyState, InlineStatus, Label, Select, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { joinRequestsApi } from '../api/join-requests.js';
import { ApproveJoinRequestDialog, RejectJoinRequestDialog, registrantName } from '../components/JoinRequestDialogs.js';
import {
  joinRequestDecidedByLabels,
  joinRequestOperatorReasonLabels,
  joinRequestOriginLabels,
  joinRequestRoutingLabels,
  joinRequestStateLabels,
} from '../lib/join-request-labels.js';

/**
 * The operator's join-request queue (`specs/191-membership-join-requests/`
 * `contracts/admin-api.md` §3; FR-070 – FR-074, FR-107) at
 * `/organizations/join-requests` — by default the pending requests, oldest
 * first, of every Organization the operator reaches (the API filters).
 *
 * `?state=` and `?routing=` are the filters; `?organizationId=` narrows to one
 * Organization (the detail's *Join requests (n)* link); `?request=<id>` opens
 * one request's detail (the bell's link). The detail shows *Placed in* for an
 * approved request — named only within the operator's reach. Approve and
 * reject are offered to `organizations:decide-join-requests`, whatever the
 * routing (FR-073), as immediate actions.
 */
type StateFilter = AdminJoinRequestListQuery['state'];
const STATE_FILTERS: readonly StateFilter[] = ['pending', 'awaiting_email_confirmation', 'decided', 'all'];

function stateFilterOf(value: string | null): StateFilter {
  if (value === 'decided' || value === 'all') return value;
  return ORGANIZATION_JOIN_REQUEST_STATES.find((s) => s === value) ?? 'pending';
}

function routingFilterOf(value: string | null): OrganizationJoinRequestRouting | null {
  return value === 'operator' || value === 'organization_administrators' ? value : null;
}

type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; rows: AdminJoinRequestView[]; total: number };
type Deciding = { kind: 'approve' | 'reject'; request: AdminJoinRequestView } | null;

export function OrganizationJoinRequestsPage(): ReactNode {
  const own = useTranslation('organizations');
  const { language } = useTranslationContext();
  const stateId = useId();
  const routingId = useId();
  const isVisible = useSurfaceVisibility();
  const canDecide = isVisible({ module: 'organizations', requiredPermission: 'organizations:decide-join-requests' });
  const [searchParams, setSearchParams] = useSearchParams();
  const state = stateFilterOf(searchParams.get('state'));
  const routing = routingFilterOf(searchParams.get('routing'));
  const organizationId = searchParams.get('organizationId');
  const openId = searchParams.get('request');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [deciding, setDeciding] = useState<Deciding>(null);
  const status = useInlineStatus();

  const read = useCallback(async (): Promise<void> => {
    try {
      const page = await joinRequestsApi.list({
        state,
        ...(routing ? { routing } : {}),
        ...(organizationId ? { organizationId } : {}),
        sort: 'createdAt',
      });
      setLoad({ kind: 'ready', rows: page.data, total: page.meta.total });
    } catch (err) {
      setLoad({ kind: 'error', message: err instanceof ApiError ? err.envelope.error.message : own('joinRequests.list.loadError') });
    }
  }, [state, routing, organizationId, own]);

  useEffect(() => {
    setLoad({ kind: 'loading' });
    void read();
  }, [read]);

  const setParam = (key: string, value: string | null): void =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  const decided = async (view: AdminJoinRequestView, kind: 'approve' | 'reject'): Promise<void> => {
    setDeciding(null);
    status.show(own(kind === 'approve' ? 'joinRequests.action.approved' : 'joinRequests.action.rejected'));
    await read();
    if (openId === view.id) setParam('request', view.id);
  };

  const decisionButtons = (row: AdminJoinRequestView): ReactNode =>
    canDecide && row.state === 'pending' ? (
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={own('joinRequests.action.approveRow', { name: registrantName(row) })}
          onClick={(): void => setDeciding({ kind: 'approve', request: row })}
        >
          {own('joinRequests.action.approve')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-destructive text-destructive"
          aria-label={own('joinRequests.action.rejectRow', { name: registrantName(row) })}
          onClick={(): void => setDeciding({ kind: 'reject', request: row })}
        >
          {own('joinRequests.action.reject')}
        </Button>
      </div>
    ) : null;

  return (
    <>
      <ListPage
        title={own('joinRequests.list.title')}
        description={own('joinRequests.list.description')}
        toolbar={
          <>
            <div className="grid gap-1.5">
              <Label htmlFor={stateId}>{own('joinRequests.list.filter.state')}</Label>
              <Select id={stateId} className="w-56" value={state} onChange={(e): void => setParam('state', e.target.value)}>
                {STATE_FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {value === 'decided'
                      ? own('joinRequests.list.filter.stateDecided')
                      : value === 'all'
                        ? own('joinRequests.list.filter.stateAll')
                        : joinRequestStateLabels.label(own, value)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={routingId}>{own('joinRequests.list.filter.routing')}</Label>
              <Select id={routingId} className="w-56" value={routing ?? ''} onChange={(e): void => setParam('routing', e.target.value)}>
                <option value="">{own('joinRequests.list.filter.routingAny')}</option>
                {joinRequestRoutingLabels.options(own).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
            {organizationId ? (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                {own('joinRequests.list.filter.organization')}
                <Button type="button" variant="link" size="sm" onClick={(): void => setParam('organizationId', null)}>
                  {own('joinRequests.list.filter.clearOrganization')}
                </Button>
              </p>
            ) : null}
            <InlineStatus {...status.props} className="max-w-sm" />
          </>
        }
        load={load.kind === 'error' ? { kind: 'error', message: load.message } : { kind: load.kind }}
        onRetry={(): void => void read()}
      >
        <ResponsiveTable
          label={own('joinRequests.list.title')}
          data={load.kind === 'ready' ? load.rows : []}
          keyExtractor={(row): string => row.id}
          emptyState={
            <EmptyState icon={<UserPlus />} title={own('joinRequests.list.empty.title')} description={own('joinRequests.list.empty.description')} />
          }
          columns={[
            {
              id: 'person',
              header: own('joinRequests.list.column.person'),
              primary: true,
              render: (row): ReactNode => (
                <span className="grid">
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto justify-start p-0"
                    aria-label={own('joinRequests.list.openRow', { name: registrantName(row) })}
                    onClick={(): void => setParam('request', row.id)}
                  >
                    {registrantName(row)}
                  </Button>
                  <span className="text-xs text-muted-foreground">{row.registrant.email}</span>
                </span>
              ),
            },
            {
              id: 'organization',
              header: own('joinRequests.list.column.organization'),
              render: (row): ReactNode => (
                <Link className="underline underline-offset-2" to={`/organizations/${row.organization.id}`}>
                  {row.organization.name}
                </Link>
              ),
            },
            {
              id: 'routing',
              header: own('joinRequests.list.column.routing'),
              hideOnMobile: true,
              render: (row): ReactNode => <span>{joinRequestRoutingLabels.label(own, row.routing)}</span>,
            },
            {
              id: 'state',
              header: own('joinRequests.list.column.state'),
              render: (row): ReactNode => <Badge variant="outline">{joinRequestStateLabels.label(own, row.state)}</Badge>,
            },
            {
              id: 'created',
              header: own('joinRequests.list.column.created'),
              hideOnMobile: true,
              render: (row): ReactNode => <time dateTime={row.createdAt}>{formatDateTime(row.createdAt, language)}</time>,
            },
          ]}
          renderActions={decisionButtons}
        />
      </ListPage>
      {openId ? (
        <JoinRequestDetail
          id={openId}
          onClose={(): void => setParam('request', null)}
          actions={(row): ReactNode => decisionButtons(row)}
        />
      ) : null}
      {deciding?.kind === 'approve' ? (
        <ApproveJoinRequestDialog request={deciding.request} onClose={(): void => setDeciding(null)} onDecided={(view) => decided(view, 'approve')} />
      ) : null}
      {deciding?.kind === 'reject' ? (
        <RejectJoinRequestDialog request={deciding.request} onClose={(): void => setDeciding(null)} onDecided={(view) => decided(view, 'reject')} />
      ) : null}
    </>
  );
}

/** One request's detail, in a drawer (`placement="end"`); `?request=<id>` opens it. */
function JoinRequestDetail({
  id,
  onClose,
  actions,
}: {
  id: string;
  onClose: () => void;
  actions: (row: AdminJoinRequestView) => ReactNode;
}): ReactNode {
  const own = useTranslation('organizations');
  const { language } = useTranslationContext();
  const [load, setLoad] = useState<{ kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; row: AdminJoinRequestView }>({ kind: 'loading' });

  const read = useCallback(async (): Promise<void> => {
    setLoad({ kind: 'loading' });
    try {
      setLoad({ kind: 'ready', row: await joinRequestsApi.get(id) });
    } catch {
      setLoad({ kind: 'error' });
    }
  }, [id]);

  useEffect(() => {
    void read();
  }, [read]);

  const date = (value: string | null): ReactNode => (value ? <time dateTime={value}>{formatDateTime(value, language)}</time> : '—');
  const row = load.kind === 'ready' ? load.row : null;

  return (
    <ModalDialog title={own('joinRequests.detail.title')} onClose={onClose} placement="end" footer={row ? actions(row) : undefined}>
      {load.kind === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {own('joinRequests.approve.loading')}
        </p>
      ) : null}
      {load.kind === 'error' ? (
        <div role="alert" className="space-y-2 text-sm">
          <p className="text-destructive">{own('joinRequests.detail.loadError')}</p>
          <Button type="button" variant="outline" size="sm" onClick={(): void => void read()}>
            {own('joinRequests.approve.retry')}
          </Button>
        </div>
      ) : null}
      {row ? (
        <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{own('joinRequests.detail.registrant')}</dt>
          <dd>
            {registrantName(row)}
            <br />
            <span className="text-muted-foreground">{row.registrant.email}</span>
          </dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.organization')}</dt>
          <dd>
            <Link className="underline underline-offset-2" to={`/organizations/${row.organization.id}`}>
              {row.organization.name}
            </Link>
          </dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.requestedName')}</dt>
          <dd>{row.requestedName ?? '—'}</dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.note')}</dt>
          <dd className="whitespace-pre-wrap">{row.note ?? '—'}</dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.state')}</dt>
          <dd>{joinRequestStateLabels.label(own, row.state)}</dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.routing')}</dt>
          <dd>{joinRequestRoutingLabels.label(own, row.routing)}</dd>
          {row.operatorReason ? (
            <>
              <dt className="text-muted-foreground">{own('joinRequests.detail.operatorReason')}</dt>
              <dd>{joinRequestOperatorReasonLabels.label(own, row.operatorReason)}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{own('joinRequests.detail.origin')}</dt>
          <dd>{joinRequestOriginLabels.label(own, row.origin)}</dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.created')}</dt>
          <dd>{date(row.createdAt)}</dd>
          <dt className="text-muted-foreground">{own('joinRequests.detail.expires')}</dt>
          <dd>{date(row.expiresAt)}</dd>
          {row.decidedAt ? (
            <>
              <dt className="text-muted-foreground">{own('joinRequests.detail.decided')}</dt>
              <dd>{date(row.decidedAt)}</dd>
              <dt className="text-muted-foreground">{own('joinRequests.detail.decidedBy')}</dt>
              <dd>{joinRequestDecidedByLabels.label(own, row.decidedByKind)}</dd>
            </>
          ) : null}
          {row.state === 'approved' && row.placement ? (
            <>
              <dt className="text-muted-foreground">{own('joinRequests.detail.placedIn')}</dt>
              <dd>
                {row.placement.organization ? (
                  <Link className="underline underline-offset-2" to={`/organizations/${row.placement.organization.id}`}>
                    {row.placement.organization.name}
                  </Link>
                ) : (
                  own('joinRequests.detail.placedInBranch')
                )}
              </dd>
              {row.grantedRole ? (
                <>
                  <dt className="text-muted-foreground">{own('joinRequests.detail.role')}</dt>
                  <dd>{row.grantedRole.name}</dd>
                </>
              ) : null}
            </>
          ) : null}
        </dl>
      ) : null}
    </ModalDialog>
  );
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default OrganizationJoinRequestsPage;
