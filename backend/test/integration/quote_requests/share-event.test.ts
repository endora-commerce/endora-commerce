import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_HOOKABLE_ACTIONS,
  RFQ_SHARED_EVENT,
  RfqSharedEventV1Schema,
  defineModuleErrorCodes,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { manifest } from '../../../../packages/modules/quote_requests/src/manifest.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
const HOOK_MODULE = 'acme_approvals';
const ACME = defineModuleErrorCodes(['TEST_VETO']);

/**
 * `specs/209-quote-led-crm/` T016 (contracts/events-and-ports.md §1) — the operator's share
 * announces `rfq.shared.v1` once, after it committed, in the published shape. A share the
 * module refuses, or one a `beforeCommit` hook vetoes, announces nothing. The event is the
 * quote module's own, so it is emitted whether CRM is on or not.
 */
describe('rfq.shared.v1 — the share announces itself after commit', () => {
  let h: BackendServerHandle;
  let original: unknown;

  interface AdminDeps {
    commandBus: unknown;
  }
  const adminDeps = (): AdminDeps =>
    (h.container.resolve('quoteRequests') as { handle(): { adminService: { deps: AdminDeps } } }).handle().adminService.deps;

  /** Every `rfq.shared.v1` payload, with whether the share was committed when it arrived. */
  function listen(): { seen: Array<{ payload: unknown; committed: boolean }>; stop: () => void } {
    const seen: Array<{ payload: unknown; committed: boolean }> = [];
    const stop = (h.eventBus as unknown as { on(name: string, fn: (payload: unknown) => Promise<void>): () => void }).on(
      RFQ_SHARED_EVENT,
      async (payload) => {
        const rfqId = (payload as { rfqId: string }).rfqId;
        const [row] = await h
          .em()
          .fork()
          .execute<Array<{ shared_with_customer: boolean }>>(`select "shared_with_customer" from "quote_requests" where "id" = ?`, [
            rfqId,
          ]);
        seen.push({ payload, committed: row?.shared_with_customer === true });
      },
    );
    return { seen, stop };
  }

  function withVeto(): void {
    const entry: CommandHookEntry = {
      id: 'approval-gate',
      on: QUOTE_REQUEST_HOOKABLE_ACTIONS.share,
      phase: 'beforeCommit',
      handler: async () => {
        throw new CommandHookRefusal(409, ACME.TEST_VETO, 'An approval is still pending.');
      },
    };
    const registry = sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'quote_requests', ...declaration })),
      moduleDependencies: { [HOOK_MODULE]: ['quote_requests'] },
      hooks: [{ moduleId: HOOK_MODULE, entries: [entry] }],
      isPresent: () => true,
    });
    adminDeps().commandBus = new CommandBus(h.orm, h.auditLogService, h.eventBus as EventBus, { hooks: registry });
  }

  async function draft(expiresInDays?: number): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 9 }],
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  const share = (id: string) => h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN });
  /** The bus dispatches after commit; let the listener's own read settle. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  beforeAll(async () => {
    h = await setupBackendServer();
    original = adminDeps().commandBus;
  }, 120_000);

  afterEach(() => {
    adminDeps().commandBus = original;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('a share emits once, after commit, in the published shape', async () => {
    const id = await draft(5);
    const { seen, stop } = listen();
    try {
      const res = await share(id);
      expect(res.statusCode, res.body).toBe(200);
      await settle();
      const body = (res.json() as { data: { expiresAt: string | null } }).data;
      expect(seen).toHaveLength(1);
      expect(seen[0]!.committed).toBe(true);
      const payload = RfqSharedEventV1Schema.parse(seen[0]!.payload);
      expect(payload).toMatchObject({
        rfqId: id,
        organizationId: TEST_ORGANIZATION_ID,
        sharedByAdminUserId: TEST_ADMIN_ID,
        expiresAt: body.expiresAt,
        currentRevisionNumber: 1,
      });
    } finally {
      stop();
    }
  });

  it('create then share emits once — the create announces no share', async () => {
    const { seen, stop } = listen();
    try {
      const id = await draft();
      await settle();
      expect(seen).toEqual([]);
      expect((await share(id)).statusCode).toBe(200);
      await settle();
      expect(seen.map((entry) => (entry.payload as { rfqId: string }).rfqId)).toEqual([id]);
    } finally {
      stop();
    }
  });

  it('a refused share (already shared) emits nothing more', async () => {
    const id = await draft();
    expect((await share(id)).statusCode).toBe(200);
    await settle();
    const { seen, stop } = listen();
    try {
      const again = await share(id);
      expect(again.statusCode, again.body).toBe(409);
      await settle();
      expect(seen).toEqual([]);
    } finally {
      stop();
    }
  });

  it('a share a hook vetoes emits nothing', async () => {
    withVeto();
    const id = await draft();
    const { seen, stop } = listen();
    try {
      const res = await share(id);
      expect(res.statusCode, res.body).toBe(409);
      await settle();
      expect(seen).toEqual([]);
    } finally {
      stop();
    }
  });

  it('is emitted with CRM switched off', async () => {
    await withModuleOff('crm', 'deactivated', async () => {
      const id = await draft();
      const { seen, stop } = listen();
      try {
        expect((await share(id)).statusCode).toBe(200);
        await settle();
        expect(seen).toHaveLength(1);
      } finally {
        stop();
      }
    });
  });
});
