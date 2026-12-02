// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JoinRequestPlacementList } from '@endora-commerce/contracts';
import type { ApproveJoinRequestRefusal } from '../../components/account/DecideJoinRequestDialog';

/**
 * `specs/191-membership-join-requests/` T063a (FR-104, FR-107;
 * `contracts/storefront-api.md` §4) — the approve dialog reads the request's
 * placements when it opens:
 *
 * - one placement: no *Place in* select, the role select names the company;
 * - several: the select lists the company first, labelled as such, then the
 *   branches indented by depth; the role list follows the chosen placement
 *   with its *Member* preselected;
 * - a `placement_not_active` refusal keeps the dialog open, says so and
 *   reloads the placements;
 * - the strings in English and Polish.
 *
 * jsdom does not implement `showModal()`; the stub does the part the component relies on.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DecideJoinRequestDialog } = await import('../../components/account/DecideJoinRequestDialog');

beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as { showModal: () => void; close: () => void };
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  proto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});

const COMPANY = '00000000-0000-4000-8000-000000000c01';
const BRANCH = '00000000-0000-4000-8000-000000000c02';
const SUB = '00000000-0000-4000-8000-000000000c03';
const role = (id: string, kind: 'administrator' | 'member' | 'custom', name: string) => ({ id, kind, name });

const ONE: JoinRequestPlacementList = {
  items: [
    {
      organizationId: COMPANY,
      name: 'Acme',
      isTarget: true,
      parentOrganizationId: null,
      depth: 0,
      roles: [role('00000000-0000-4000-8000-0000000000a1', 'administrator', 'Administrator'), role('00000000-0000-4000-8000-0000000000a2', 'member', 'Member')],
      defaultOrganizationRoleId: '00000000-0000-4000-8000-0000000000a2',
    },
  ],
  total: 1,
};

const SEVERAL: JoinRequestPlacementList = {
  items: [
    ONE.items[0]!,
    {
      organizationId: BRANCH,
      name: 'Acme North',
      isTarget: false,
      parentOrganizationId: COMPANY,
      depth: 1,
      roles: [role('00000000-0000-4000-8000-0000000000b1', 'administrator', 'Administrator'), role('00000000-0000-4000-8000-0000000000b2', 'member', 'Member'), role('00000000-0000-4000-8000-0000000000b3', 'custom', 'Buyer')],
      defaultOrganizationRoleId: '00000000-0000-4000-8000-0000000000b2',
    },
    {
      organizationId: SUB,
      name: 'Acme North Depot',
      isTarget: false,
      parentOrganizationId: BRANCH,
      depth: 2,
      roles: [role('00000000-0000-4000-8000-0000000000c2', 'member', 'Member')],
      defaultOrganizationRoleId: '00000000-0000-4000-8000-0000000000c2',
    },
  ],
  total: 3,
};

let host: HTMLElement | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = root = null;
});

async function open(
  placements: () => Promise<{ ok: true; list: JoinRequestPlacementList } | { ok: false }>,
  approveAction: (input: { requestId: string; expectedVersion: number; placementOrganizationId?: string; organizationRoleId?: string }) => Promise<{ refusal: ApproveJoinRequestRefusal } | void> = async () => undefined,
  locale = 'en-US',
): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DecideJoinRequestDialog
        request={{ id: '00000000-0000-4000-8000-000000000191', version: 3, registrantName: 'Anna Nowak' }}
        locale={locale}
        loadPlacements={placements}
        approveAction={approveAction}
      />,
    ),
  );
  const trigger = host.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement;
  await act(async () => {
    trigger.click();
  });
  return host;
}

const placeSelect = (el: HTMLElement) => el.querySelector('select[name="placementOrganizationId"]') as HTMLSelectElement | null;
const roleSelect = (el: HTMLElement) => el.querySelector('select[name="organizationRoleId"]') as HTMLSelectElement;
const optionTexts = (select: HTMLSelectElement) => [...select.options].map((o) => o.textContent);

describe('the approve dialog’s placement choice (T063a)', () => {
  it('reads the placements only when opened', async () => {
    const load = vi.fn(async () => ({ ok: true as const, list: ONE }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <DecideJoinRequestDialog
          request={{ id: '00000000-0000-4000-8000-000000000191', version: 3, registrantName: 'Anna Nowak' }}
          locale="en-US"
          loadPlacements={load}
          approveAction={async () => undefined}
        />,
      ),
    );
    expect(load).not.toHaveBeenCalled();
    await act(async () => {
      (host!.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement).click();
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('one placement: no Place in select, the roles of the company with Member preselected', async () => {
    const el = await open(async () => ({ ok: true, list: ONE }));
    expect(placeSelect(el)).toBeNull();
    expect(el.textContent).toContain('Role in Acme');
    expect(roleSelect(el).value).toBe('00000000-0000-4000-8000-0000000000a2');
  });

  it('several: the company first and labelled, branches indented, roles following the placement', async () => {
    const el = await open(async () => ({ ok: true, list: SEVERAL }));
    const select = placeSelect(el)!;
    expect(select).not.toBeNull();
    expect(el.textContent).toContain('Place in');
    expect(optionTexts(select)).toEqual(['Acme (this company)', '    Acme North', '        Acme North Depot']);
    expect(select.value).toBe(COMPANY);
    expect(optionTexts(roleSelect(el))).toEqual(['Administrator', 'Member']);

    await act(async () => {
      select.value = BRANCH;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(el.textContent).toContain('Role in Acme North');
    expect(optionTexts(roleSelect(el))).toEqual(['Administrator', 'Member', 'Buyer']);
    expect(roleSelect(el).value).toBe('00000000-0000-4000-8000-0000000000b2');
  });

  it('submits the chosen placement and role with the version', async () => {
    const approve = vi.fn(async () => undefined);
    const el = await open(async () => ({ ok: true, list: SEVERAL }), approve);
    await act(async () => {
      const select = placeSelect(el)!;
      select.value = BRANCH;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      (el.querySelector('[data-testid="approve-confirm"]') as HTMLButtonElement).click();
    });
    expect(approve).toHaveBeenCalledWith({
      requestId: '00000000-0000-4000-8000-000000000191',
      expectedVersion: 3,
      placementOrganizationId: BRANCH,
      organizationRoleId: '00000000-0000-4000-8000-0000000000b2',
    });
  });

  it('a placement_not_active refusal keeps the dialog open, says so and reloads the placements', async () => {
    const load = vi.fn(async () => ({ ok: true as const, list: SEVERAL }));
    const el = await open(load, async () => ({ refusal: 'placementUnavailable' as const }));
    await act(async () => {
      (el.querySelector('[data-testid="approve-confirm"]') as HTMLButtonElement).click();
    });
    expect(el.querySelector('dialog')!.hasAttribute('open')).toBe(true);
    expect(el.textContent).toContain('The selected branch is no longer available. Choose another one.');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a failed read shows a retry', async () => {
    const load = vi.fn(async () => ({ ok: false as const }));
    const el = await open(load);
    expect(el.textContent).toContain('The places could not be loaded.');
    await act(async () => {
      (el.querySelector('[data-testid="placements-retry"]') as HTMLButtonElement).click();
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('speaks Polish', async () => {
    const el = await open(async () => ({ ok: true, list: SEVERAL }), undefined, 'pl-PL');
    expect(el.textContent).toContain('Dodaj do');
    expect(optionTexts(placeSelect(el)!)[0]).toBe('Acme (ta firma)');
    expect(el.textContent).toContain('Rola w Acme');
    expect(el.textContent).toContain('Firma lub jeden z jej oddziałów. Osoba zostanie członkiem wybranej organizacji.');
  });
});
