import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import {
  JOIN_REQUEST_REJECTION_REASON_MAX,
  type AdminJoinRequestView,
  type JoinRequestPlacementList,
} from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { Button, Combobox, FormField, Select, Textarea, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { joinRequestsApi } from '../api/join-requests.js';

/**
 * The operator's decisions on one join request (`specs/191-membership-join-requests/`
 * `contracts/admin-api.md` §3; FR-073, FR-100 – FR-104, FR-107) — both
 * immediate actions, no zone-panel Save session.
 *
 * **Approve** reads the request's placements when it opens — the target and
 * its live, active branches this operator reaches, from the placements route,
 * never the kit's organization picker (which would offer ineligible ones). A
 * *Place in* combobox appears **only when more than one** is listed: the
 * target first, labelled *this company*, then branches indented by depth. The
 * role select is filled from the chosen placement's roles (the same response —
 * not the admin roles read, which needs another code; research R-30) with its
 * *Member* preselected, and re-filled on a placement change. A refusal keeps
 * the dialog open, says so, and reloads the placements.
 */

export function registrantName(request: Pick<AdminJoinRequestView, 'registrant'>): string {
  return `${request.registrant.firstName} ${request.registrant.lastName}`.trim() || request.registrant.email;
}

function refusalOf(err: unknown, own: ReturnType<typeof useTranslation>, fallbackKey: string): string {
  if (!(err instanceof ApiError)) return own(fallbackKey);
  const details = (err.envelope.error as { details?: unknown }).details;
  const issues = Array.isArray(details) ? (details as Array<{ issue?: unknown }>) : [];
  if (issues.some((detail) => detail.issue === 'placement_not_active')) return own('joinRequests.approve.refusal.placementUnavailable');
  if (err.status === 404) return own('joinRequests.approve.refusal.placementUnavailable');
  return err.envelope.error.message;
}

type Load = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; list: JoinRequestPlacementList };

export function ApproveJoinRequestDialog({
  request,
  onClose,
  onDecided,
}: {
  request: AdminJoinRequestView;
  onClose: () => void;
  onDecided: (view: AdminJoinRequestView) => void | Promise<void>;
}): ReactNode {
  const own = useTranslation('organizations');
  const formId = useId();
  const errorId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [placementId, setPlacementId] = useState<string | null>(null);
  const [roleId, setRoleId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    setLoad({ kind: 'loading' });
    try {
      const list = await joinRequestsApi.placements(request.id);
      setLoad({ kind: 'ready', list });
      setPlacementId((current) => {
        const kept = list.items.find((item) => item.organizationId === current) ?? list.items[0] ?? null;
        setRoleId((role) =>
          kept && kept.organizationId === current && kept.roles.some((r) => r.id === role) ? role : (kept?.defaultOrganizationRoleId ?? ''),
        );
        return kept?.organizationId ?? null;
      });
    } catch {
      setLoad({ kind: 'error' });
    }
  }, [request.id]);

  useEffect(() => {
    void read();
  }, [read]);

  const items = load.kind === 'ready' ? load.list.items : [];
  const placement = items.find((item) => item.organizationId === placementId) ?? null;
  const several = load.kind === 'ready' && load.list.total > 1;
  const options: ComboboxOption[] = items.map((item) => ({
    value: item.organizationId,
    label: item.isTarget ? own('joinRequests.approve.placement.thisCompany', { name: item.name }) : item.name,
  }));
  const depthOf = new Map(items.map((item) => [item.organizationId, item.depth]));

  const choose = (id: string | null): void => {
    if (id === null) return;
    setPlacementId(id);
    setRoleId(items.find((item) => item.organizationId === id)?.defaultOrganizationRoleId ?? '');
  };

  const submit = async (): Promise<void> => {
    if (!placement) return;
    setBusy(true);
    setError(null);
    try {
      const view = await joinRequestsApi.approve(request.id, {
        expectedVersion: request.version,
        ...(placement.isTarget ? {} : { placementOrganizationId: placement.organizationId }),
        ...(roleId ? { organizationRoleId: roleId } : {}),
      });
      setBusy(false);
      await onDecided(view);
    } catch (err) {
      setBusy(false);
      setError(refusalOf(err, own, 'joinRequests.approve.failed'));
      await read();
    }
  };

  return (
    <ModalDialog
      title={own('joinRequests.approve.title', { name: registrantName(request) })}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {own('joinRequests.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || !placement} aria-busy={busy || undefined}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {own('joinRequests.approve.confirm')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="space-y-4 text-sm"
        onSubmit={(e): void => {
          e.preventDefault();
          void submit();
        }}
      >
        {load.kind === 'loading' ? (
          <p role="status" className="text-muted-foreground">
            {own('joinRequests.approve.loading')}
          </p>
        ) : null}
        {load.kind === 'error' ? (
          <div role="alert" className="space-y-2">
            <p className="text-destructive">{own('joinRequests.approve.loadError')}</p>
            <Button type="button" variant="outline" size="sm" onClick={(): void => void read()}>
              {own('joinRequests.approve.retry')}
            </Button>
          </div>
        ) : null}
        {several ? (
          <FormField label={own('joinRequests.approve.placement.label')} hint={own('joinRequests.approve.placement.help')}>
            <Combobox
              options={options}
              value={placementId}
              onChange={choose}
              placeholder={own('joinRequests.approve.placement.search')}
              emptyMessage={own('joinRequests.approve.placement.empty')}
              ariaLabel={own('joinRequests.approve.placement.label')}
              disabled={busy}
              renderOption={(option): ReactNode => (
                <span style={{ paddingInlineStart: `${(depthOf.get(option.value) ?? 0) * 1}rem` }}>{option.label}</span>
              )}
            />
          </FormField>
        ) : null}
        {placement ? (
          <FormField label={own('joinRequests.approve.role.label', { name: placement.name })}>
            <Select value={roleId} disabled={busy} onChange={(e): void => setRoleId(e.target.value)}>
              {placement.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
        {/* Mounted before it has text, so a refusal that arrives is announced. */}
        <p id={errorId} role="alert" className="text-destructive">
          {error}
        </p>
      </form>
    </ModalDialog>
  );
}

export function RejectJoinRequestDialog({
  request,
  onClose,
  onDecided,
}: {
  request: AdminJoinRequestView;
  onClose: () => void;
  onDecided: (view: AdminJoinRequestView) => void | Promise<void>;
}): ReactNode {
  const own = useTranslation('organizations');
  const formId = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const trimmed = reason.trim();
      const view = await joinRequestsApi.reject(request.id, { expectedVersion: request.version, ...(trimmed ? { reason: trimmed } : {}) });
      setBusy(false);
      await onDecided(view);
    } catch (err) {
      setBusy(false);
      setError(err instanceof ApiError ? err.envelope.error.message : own('joinRequests.reject.failed'));
    }
  };

  return (
    <ModalDialog
      title={own('joinRequests.reject.title', { name: registrantName(request) })}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={reason.trim() === ''}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {own('joinRequests.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="destructive" disabled={busy} aria-busy={busy || undefined}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {own('joinRequests.reject.confirm')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="space-y-4 text-sm"
        onSubmit={(e): void => {
          e.preventDefault();
          void submit();
        }}
      >
        <FormField label={own('joinRequests.reject.reason')} hint={own('joinRequests.reject.hint')}>
          <Textarea value={reason} maxLength={JOIN_REQUEST_REJECTION_REASON_MAX} rows={4} disabled={busy} onChange={(e): void => setReason(e.target.value)} />
        </FormField>
        <p role="alert" className="text-destructive">
          {error}
        </p>
      </form>
    </ModalDialog>
  );
}
