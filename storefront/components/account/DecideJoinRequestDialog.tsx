'use client';

import { useId, useState, type ReactNode } from 'react';
import type { JoinRequestPlacementList } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { ModalDialog, ModalDialogAction, ModalDialogClose } from '../ModalDialog';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §4;
 * FR-100 – FR-104, FR-107) — **Approve** for one request on the members
 * screen's *Join requests* tab.
 *
 * The dialog reads the request's placements when it opens (the server decides
 * them — the company alone without roll-up, its active branches with it). A
 * *Place in* select appears **only when more than one** is listed: the company
 * first, labelled as such, then branches indented by depth, and a search
 * field above ten items. The role select is filled from the chosen
 * placement's roles with its *Member* preselected, and re-filled when the
 * placement changes. A refusal on submit — the branch went away, or the
 * request was decided meanwhile — keeps the dialog open, says so and reloads
 * the placements; a success is the action's redirect back to the page.
 */
export type PlacementsAnswer = { ok: true; list: JoinRequestPlacementList } | { ok: false };

/** What a refused approval answers; a success never returns (the action redirects). */
export type ApproveJoinRequestRefusal = 'placementUnavailable' | 'decided' | 'notApprovable' | 'failed';

export interface ApproveJoinRequestInput {
  requestId: string;
  expectedVersion: number;
  placementOrganizationId?: string;
  organizationRoleId?: string;
}

/** Above this many placements the select gets a search field (§4). */
const SEARCH_ABOVE = 10;
/** Four non-breaking spaces per level: an `<option>` takes no padding. */
const INDENT = '    ';

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'failed' } | { state: 'ready'; list: JoinRequestPlacementList };

export function DecideJoinRequestDialog({
  request,
  locale,
  triggerClassName,
  loadPlacements,
  approveAction,
}: {
  request: { id: string; version: number; registrantName: string };
  /** The page language, from the server component that renders this (issue #85). */
  locale: string;
  triggerClassName?: string;
  loadPlacements: (requestId: string, q?: string) => Promise<PlacementsAnswer>;
  approveAction: (input: ApproveJoinRequestInput) => Promise<{ refusal: ApproveJoinRequestRefusal } | void>;
}): ReactNode {
  const t = useTranslator(locale);
  const fieldId = useId();
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const [placementId, setPlacementId] = useState<string | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [refusal, setRefusal] = useState<ApproveJoinRequestRefusal | null>(null);

  const reload = async (q?: string): Promise<void> => {
    setLoad({ state: 'loading' });
    let answer: PlacementsAnswer;
    try {
      answer = await loadPlacements(request.id, q);
    } catch {
      answer = { ok: false };
    }
    if (!answer.ok) {
      setLoad({ state: 'failed' });
      return;
    }
    const list = answer.list;
    setLoad({ state: 'ready', list });
    // Keep the choice while it is still offered; else the company (listed first).
    const kept = list.items.find((item) => item.organizationId === placementId) ?? list.items[0];
    setPlacementId(kept?.organizationId ?? null);
    setRoleId(kept && kept.organizationId === placementId && kept.roles.some((r) => r.id === roleId) ? roleId : (kept?.defaultOrganizationRoleId ?? null));
  };

  const items = load.state === 'ready' ? load.list.items : [];
  const placement = items.find((item) => item.organizationId === placementId) ?? null;
  const several = load.state === 'ready' && load.list.total > 1;
  const filtered = query.trim() === '' ? items : items.filter((item) => item.isTarget || item.name.toLowerCase().includes(query.trim().toLowerCase()));

  const choose = (id: string): void => {
    setPlacementId(id);
    setRoleId(items.find((item) => item.organizationId === id)?.defaultOrganizationRoleId ?? null);
  };

  const confirm = async (): Promise<void> => {
    setRefusal(null);
    const answer = await approveAction({
      requestId: request.id,
      expectedVersion: request.version,
      ...(placement && !placement.isTarget ? { placementOrganizationId: placement.organizationId } : {}),
      ...(roleId ? { organizationRoleId: roleId } : {}),
    });
    if (answer && 'refusal' in answer) {
      setRefusal(answer.refusal);
      await reload();
      // Keeps the dialog open: `ModalDialogAction` closes only on success or a redirect.
      throw new Error(answer.refusal);
    }
  };

  const placementLabel = (item: JoinRequestPlacementList['items'][number]): string =>
    item.isTarget
      ? format(t('account.joinRequests.approve.placement.thisCompany'), { name: item.name })
      : `${INDENT.repeat(Math.max(item.depth, 1))}${item.name}`;

  return (
    <ModalDialog
      triggerLabel={t('account.joinRequests.approve.trigger')}
      title={format(t('account.joinRequests.approve.title'), { name: request.registrantName })}
      closeLabel={t('account.common.close')}
      {...(triggerClassName ? { triggerClassName } : {})}
      onOpen={(): void => {
        setRefusal(null);
        void reload();
      }}
      footer={
        <>
          <ModalDialogClose className="btn btn--outline">{t('account.common.cancel')}</ModalDialogClose>
          {load.state === 'ready' && placement ? (
            <ModalDialogAction
              className="btn"
              pendingLabel={t('account.joinRequests.approve.pending')}
              action={confirm}
            >
              <span data-testid="approve-confirm">{t('account.joinRequests.approve.confirm')}</span>
            </ModalDialogAction>
          ) : null}
        </>
      }
    >
      {load.state === 'loading' || load.state === 'idle' ? (
        <p className="m-0 text-muted" role="status">
          {t('account.joinRequests.approve.loading')}
        </p>
      ) : null}
      {load.state === 'failed' ? (
        <div role="alert">
          <p className="m-0 text-bad">{t('account.joinRequests.approve.loadFailed')}</p>
          <button type="button" className="btn btn--outline btn--sm min-h-touch mt-2" data-testid="placements-retry" onClick={(): void => void reload()}>
            {t('account.joinRequests.approve.retry')}
          </button>
        </div>
      ) : null}
      {load.state === 'ready' ? (
        <>
          {several ? (
            <div className="b2b-auth__field">
              <label htmlFor={`${fieldId}-placement`}>{t('account.joinRequests.approve.placement.label')}</label>
              {items.length > SEARCH_ABOVE ? (
                <input
                  type="search"
                  aria-label={t('account.joinRequests.approve.placement.search')}
                  placeholder={t('account.joinRequests.approve.placement.search')}
                  value={query}
                  onChange={(e): void => setQuery(e.target.value)}
                  className="mb-2"
                />
              ) : null}
              <select
                id={`${fieldId}-placement`}
                name="placementOrganizationId"
                className="industria-select h-touch"
                aria-describedby={`${fieldId}-placement-help`}
                value={placementId ?? ''}
                onChange={(e): void => choose(e.target.value)}
                data-autofocus=""
              >
                {filtered.map((item) => (
                  <option key={item.organizationId} value={item.organizationId}>
                    {placementLabel(item)}
                  </option>
                ))}
              </select>
              <p id={`${fieldId}-placement-help`} className="mt-1 mb-0 text-[13px] text-muted">
                {t('account.joinRequests.approve.placement.help')}
              </p>
              {filtered.length <= 1 && query.trim() !== '' ? (
                <p className="mt-1 mb-0 text-[13px] text-muted" role="status">
                  {t('account.joinRequests.approve.placement.empty')}
                </p>
              ) : null}
            </div>
          ) : null}
          {placement ? (
            <div className="b2b-auth__field">
              <label htmlFor={`${fieldId}-role`}>{format(t('account.joinRequests.approve.role.label'), { name: placement.name })}</label>
              <select
                id={`${fieldId}-role`}
                name="organizationRoleId"
                className="industria-select h-touch"
                value={roleId ?? ''}
                onChange={(e): void => setRoleId(e.target.value)}
                {...(several ? {} : { 'data-autofocus': '' })}
              >
                {placement.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </>
      ) : null}
      <div role="status">
        {refusal ? <p className="mt-2 mb-0 text-[13px] text-bad">{t(`account.joinRequests.approve.refusal.${refusal}`)}</p> : null}
      </div>
    </ModalDialog>
  );
}
